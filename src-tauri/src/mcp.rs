//! Claude がアプリの状態を読み、操作するための MCP サーバー(HTTP、127.0.0.1 だけで待ち受ける)。
//! ツールの中身は WebView の JS が持つので、ここは認証と JSON-RPC の受け渡しだけを行う
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

pub const SERVER_NAME: &str = "p5paint";
/// p5 の時間切れ(最大 600 秒)より長くして、実行を待つツールが先に切れないようにする
const FORWARD_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// WebView に依頼を届ける口。単体テストでは差し替える
pub trait Forward: Send + Sync {
  fn forward(&self, method: &str, params: Value, allow_write: bool) -> Result<Value, String>;
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
  json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// JSON-RPC の 1 件を処理する。通知(id が無い)には何も返さない
pub fn handle(body: &str, allow_write: bool, fwd: &dyn Forward) -> Option<Value> {
  let msg: Value = match serde_json::from_str(body) {
    Ok(v) => v,
    Err(_) => return Some(rpc_error(Value::Null, -32700, "parse error")),
  };
  let id = msg.get("id").cloned()?;
  let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
  let result = match method {
    "initialize" => Ok(json!({
      "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
      "capabilities": { "tools": {} },
      "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
    })),
    "ping" => Ok(json!({})),
    "tools/list" | "tools/call" => fwd.forward(method, msg.get("params").cloned().unwrap_or(json!({})), allow_write),
    _ => return Some(rpc_error(id, -32601, "method not found")),
  };
  Some(match result {
    Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
    Err(e) => rpc_error(id, -32603, &e),
  })
}

/// WebView にイベントで依頼し、mcp_reply で返事が来るまで待つ
struct WebviewForward {
  app: AppHandle,
  pending: Mutex<HashMap<u64, Sender<Value>>>,
  next: AtomicU64,
}

impl Forward for WebviewForward {
  fn forward(&self, method: &str, params: Value, allow_write: bool) -> Result<Value, String> {
    let id = self.next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    self.pending.lock().unwrap().insert(id, tx);
    let sent = self.app.emit("mcp-request", json!({ "id": id, "method": method, "params": params, "allowWrite": allow_write }));
    let reply = sent.map_err(|e| e.to_string()).and_then(|_| rx.recv_timeout(FORWARD_TIMEOUT).map_err(|_| "アプリが応答しませんでした".to_string()));
    self.pending.lock().unwrap().remove(&id);
    let reply = reply?;
    match reply.get("error").and_then(Value::as_str) {
      Some(e) => Err(e.to_string()),
      None => Ok(reply.get("result").cloned().unwrap_or(Value::Null)),
    }
  }
}

pub struct Mcp {
  pub port: u16,
  /// 送るたびに作るトークンと、そのときに操作を許可したか。claude が終わったら消す
  sessions: Mutex<HashMap<String, bool>>,
  bridge: WebviewForward,
}

impl Mcp {
  pub fn open_session(&self, allow_write: bool) -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("乱数を作れません");
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    self.sessions.lock().unwrap().insert(token.clone(), allow_write);
    token
  }

  pub fn close_session(&self, token: &str) {
    self.sessions.lock().unwrap().remove(token);
  }

  /// claude の --mcp-config に渡す設定
  pub fn config(&self, token: &str) -> String {
    json!({ "mcpServers": { SERVER_NAME: {
      "type": "http",
      "url": format!("http://127.0.0.1:{}/mcp", self.port),
      "headers": { "Authorization": format!("Bearer {token}") },
    } } })
    .to_string()
  }
}

pub fn start(app: AppHandle) -> Result<Arc<Mcp>, String> {
  let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
  let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("ポートを取得できません")?;
  let mcp = Arc::new(Mcp {
    port,
    sessions: Mutex::new(HashMap::new()),
    bridge: WebviewForward { app, pending: Mutex::new(HashMap::new()), next: AtomicU64::new(1) },
  });
  let shared = mcp.clone();
  std::thread::spawn(move || {
    for request in server.incoming_requests() {
      let mcp = shared.clone();
      // p5 の実行を待つツールがあるので、要求ごとに別のスレッドで処理する
      std::thread::spawn(move || respond(&mcp, request));
    }
  });
  Ok(mcp)
}

fn respond(mcp: &Mcp, mut request: tiny_http::Request) {
  let auth = request
    .headers()
    .iter()
    .find(|h| h.field.equiv("Authorization"))
    .map(|h| h.value.as_str().to_string());
  let allow_write = auth
    .as_deref()
    .and_then(|v| v.strip_prefix("Bearer "))
    .and_then(|t| mcp.sessions.lock().unwrap().get(t).copied());
  let Some(allow_write) = allow_write else {
    let _ = request.respond(tiny_http::Response::empty(401));
    return;
  };
  if request.url() != "/mcp" {
    let _ = request.respond(tiny_http::Response::empty(404));
    return;
  }
  // 通知を流す GET(SSE)は使わない
  if *request.method() != tiny_http::Method::Post {
    let _ = request.respond(tiny_http::Response::empty(405));
    return;
  }
  let mut body = String::new();
  if request.as_reader().read_to_string(&mut body).is_err() {
    let _ = request.respond(tiny_http::Response::empty(400));
    return;
  }
  match handle(&body, allow_write, &mcp.bridge) {
    None => {
      let _ = request.respond(tiny_http::Response::empty(202));
    }
    Some(v) => {
      let header: tiny_http::Header = "Content-Type: application/json".parse().unwrap();
      let _ = request.respond(tiny_http::Response::from_string(v.to_string()).with_header(header));
    }
  }
}

#[tauri::command]
pub fn mcp_reply(mcp: State<'_, Arc<Mcp>>, id: u64, reply: Value) {
  if let Some(tx) = mcp.bridge.pending.lock().unwrap().remove(&id) {
    let _ = tx.send(reply);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  struct Fake;
  impl Forward for Fake {
    fn forward(&self, method: &str, params: Value, allow_write: bool) -> Result<Value, String> {
      if params.get("fail").is_some() {
        return Err("失敗".into());
      }
      Ok(json!({ "method": method, "params": params, "allowWrite": allow_write }))
    }
  }

  #[test]
  fn initialize_echoes_protocol_version() {
    let r = handle(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#, false, &Fake).unwrap();
    assert_eq!(r["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(r["result"]["serverInfo"]["name"], SERVER_NAME);
    assert!(r["result"]["capabilities"]["tools"].is_object());
  }

  #[test]
  fn notifications_get_no_response() {
    assert!(handle(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, false, &Fake).is_none());
  }

  #[test]
  fn tools_are_forwarded_with_the_write_flag() {
    let r = handle(r#"{"jsonrpc":"2.0","id":"a","method":"tools/call","params":{"name":"x"}}"#, true, &Fake).unwrap();
    assert_eq!(r["id"], "a");
    assert_eq!(r["result"]["method"], "tools/call");
    assert_eq!(r["result"]["params"]["name"], "x");
    assert_eq!(r["result"]["allowWrite"], true);
  }

  #[test]
  fn errors_become_json_rpc_errors() {
    let r = handle(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"fail":1}}"#, false, &Fake).unwrap();
    assert_eq!(r["error"]["code"], -32603);
    assert_eq!(r["error"]["message"], "失敗");
    let r = handle(r#"{"jsonrpc":"2.0","id":3,"method":"resources/list"}"#, false, &Fake).unwrap();
    assert_eq!(r["error"]["code"], -32601);
    let r = handle("not json", false, &Fake).unwrap();
    assert_eq!(r["error"]["code"], -32700);
  }
}
