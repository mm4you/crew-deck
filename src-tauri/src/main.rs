#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
async fn pick_repo_folder(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Chọn thư mục Git")
            .blocking_pick_folder()
            .map(|folder| {
                folder
                    .into_path()
                    .map_err(|err| err.to_string())?
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "Không thể đọc đường dẫn thư mục.".into())
            })
            .transpose()
    })
    .await
    .map_err(|err| err.to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![pick_repo_folder])
        .setup(|app| {
            // The preview uses the existing local server while the Rust backend is migrated.
            let url = app.config().build.dev_url.clone().ok_or("Missing devUrl")?;
            let origin = url.origin();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("CrewDeck")
                .decorations(false)
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 680.0)
                .on_navigation(move |target| target.origin() == origin)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("CrewDeck desktop preview failed to start");
}
