//! チャット欄から `claude -p` を呼ぶ。出力(stream-json)は 1 行ずつ Channel で画面に送る
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::mcp::{Mcp, SERVER_NAME};

/// 中止とアプリの終了で止められるように、動いている claude を要求の ID ごとに持つ
#[derive(Default)]
pub struct Running(Mutex<HashMap<u32, Child>>);

impl Running {
  pub fn kill_all(&self) {
    let mut map = self.0.lock().unwrap();
    for (_, mut child) in map.drain() {
      let _ = child.kill();
      let _ = child.wait();
    }
  }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChatMessage {
  Line { line: String },
  /// 最後の行より先に invoke の結果が届くことがあるので、終わりも同じ Channel で知らせる
  Exit { code: Option<i32>, stderr: String, aborted: bool },
}

/// `--resume` の値に別のオプションを紛れ込ませないため、UUID の形だけを通す
fn is_uuid(s: &str) -> bool {
  s.len() == 36
    && s.char_indices().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// エクスプローラーから起動すると PATH がシェルと違うことがあるので、既定の導入先も試す
fn candidates() -> Vec<PathBuf> {
  let mut list = vec![PathBuf::from("claude")];
  if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
    let exe = if cfg!(windows) { "claude.exe" } else { "claude" };
    list.push(PathBuf::from(home).join(".local").join("bin").join(exe));
  }
  if cfg!(windows) {
    list.push(PathBuf::from("claude.cmd"));
  }
  list
}

fn spawn(args: &[String], cwd: &Path) -> Result<Child, String> {
  for program in candidates() {
    let mut cmd = Command::new(&program);
    cmd.args(args).current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // -p は既定で MCP の接続を待たずに答え始め、最初の応答でツールが見えないので、接続を待たせる
    cmd.env("MCP_CONNECTION_NONBLOCKING", "false");
    // HTTP の MCP のツールは約 60 秒で切れるので、p5 の実行を待つツールのために延ばす(ミリ秒)
    cmd.env("MCP_TOOL_TIMEOUT", "900000");
    #[cfg(windows)]
    {
      // リリース版はコンソールの無いアプリなので、送るたびに黒い窓が出ないようにする
      use std::os::windows::process::CommandExt;
      cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
      Ok(child) => return Ok(child),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
      Err(e) => return Err(format!("claude を起動できませんでした: {e}")),
    }
  }
  Err("claude コマンドが見つかりません。Claude Code を入れて、ログインしてください".into())
}

#[tauri::command]
pub async fn claude_send(
  app: AppHandle,
  id: u32,
  prompt: String,
  system_prompt: String,
  session_id: Option<String>,
  allow_write: bool,
  on_event: Channel<ChatMessage>,
) -> Result<(), String> {
  if let Some(s) = &session_id {
    if !is_uuid(s) {
      return Err("会話の ID が正しくありません".into());
    }
  }
  // --resume は作業フォルダーごとに会話を探すので、毎回同じフォルダーで動かす
  let cwd = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("claude-chat");
  std::fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;

  // 組み込みのツール・ほかの MCP・スキルは使わせず、このアプリの MCP だけを許可する。
  // 操作を許可しないときは、MCP の側で書き込みのツールを隠し、呼ばれても断る
  let mcp = app.state::<Arc<Mcp>>().inner().clone();
  let token = mcp.open_session(allow_write);
  let mut args: Vec<String> = [
    "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
  ]
  .iter()
  .map(|s| s.to_string())
  .collect();
  args.push("--mcp-config".into());
  args.push(mcp.config(&token));
  args.push("--allowedTools".into());
  args.push(format!("mcp__{SERVER_NAME}"));
  // 値が「-」で始まってもオプションと取り違えられないように、= でつなぐ
  args.push(format!("--system-prompt={system_prompt}"));
  if let Some(s) = session_id {
    args.push("--resume".into());
    args.push(s);
  }

  let result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    let mut child = spawn(&args, &cwd)?;
    // 本文はコマンドラインの長さの上限と引用の問題を避けるため、標準入力で渡す
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let running = app.state::<Running>();
    running.0.lock().unwrap().insert(id, child);

    let writer = std::thread::spawn(move || {
      let _ = stdin.write_all(prompt.as_bytes());
    });
    let errors = std::thread::spawn(move || {
      let mut buf = Vec::new();
      let _ = stderr.read_to_end(&mut buf);
      String::from_utf8_lossy(&buf).into_owned()
    });
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
      buf.clear();
      match reader.read_until(b'\n', &mut buf) {
        Ok(0) | Err(_) => break,
        Ok(_) => {
          let line = String::from_utf8_lossy(&buf).trim_end().to_string();
          if !line.is_empty() {
            let _ = on_event.send(ChatMessage::Line { line });
          }
        }
      }
    }
    let _ = writer.join();
    let stderr = errors.join().unwrap_or_default();
    // 中止されたときは claude_abort が取り除いて止めている
    let taken = running.0.lock().unwrap().remove(&id);
    let (code, aborted) = match taken {
      Some(mut child) => (child.wait().ok().and_then(|s| s.code()), false),
      None => (None, true),
    };
    let _ = on_event.send(ChatMessage::Exit { code, stderr, aborted });
    Ok(())
  })
  .await
  .map_err(|e| e.to_string());
  // 終わった(中止された)claude のトークンでは、もう操作させない
  mcp.close_session(&token);
  result?
}

#[tauri::command]
pub fn claude_abort(running: State<'_, Running>, id: u32) {
  let taken = running.0.lock().unwrap().remove(&id);
  if let Some(mut child) = taken {
    let _ = child.kill();
    let _ = child.wait();
  }
}
