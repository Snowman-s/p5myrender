mod claude;
mod mcp;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(claude::Running::default())
    .invoke_handler(tauri::generate_handler![claude::claude_send, claude::claude_abort, mcp::mcp_reply])
    .setup(|app| {
      app.manage(mcp::start(app.handle().clone())?);
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      // 応答の途中で閉じても、claude が残り続けないようにする
      if let tauri::RunEvent::Exit = event {
        app.state::<claude::Running>().kill_all();
      }
    });
}
