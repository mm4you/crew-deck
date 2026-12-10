#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpStream};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn server_is_up(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
}

fn stop_child(child_slot: &Arc<Mutex<Option<Child>>>) {
    if let Ok(mut guard) = child_slot.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn spawn_bundled_backend(app: &tauri::App, port: u16) -> Result<Option<Child>, String> {
    if server_is_up(port) {
        return Ok(None);
    }

    let exe_path = std::env::current_exe().map_err(|err| err.to_string())?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "Không xác định được thư mục chứa CrewDeck.exe".to_string())?;

    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let node_exe = exe_dir.join("runtime").join(node_name);
    let app_dir = exe_dir.join("app");
    let monitor_mjs = app_dir.join("monitor.mjs");

    if !node_exe.is_file() || !monitor_mjs.is_file() {
        return Ok(None);
    }

    let data_dir = match std::env::var_os("CREWDECK_DATA_DIR") {
        Some(value) if !value.is_empty() => std::path::PathBuf::from(value),
        _ => {
            let dir = app
                .path()
                .app_local_data_dir()
                .map_err(|err| err.to_string())?;
            std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
            dir
        }
    };

    let mut cmd = Command::new(&node_exe);
    cmd.arg(&monitor_mjs)
        .current_dir(&app_dir)
        .env("ANTI_MONITOR_PORT", port.to_string())
        .env("CREWDECK_DATA_DIR", &data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Không khởi động được runtime CrewDeck: {err}"))?;

    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if server_is_up(port) {
            return Ok(Some(child));
        }
        if let Some(status) = child.try_wait().map_err(|err| err.to_string())? {
            return Err(format!("Backend CrewDeck thoát sớm với mã {status}."));
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let _ = child.kill();
    let _ = child.wait();
    Err("Quá thời gian chờ backend CrewDeck sẵn sàng trên cổng 5186.".into())
}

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
    let backend_child: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
    let backend_setup = Arc::clone(&backend_child);
    let backend_exit = Arc::clone(&backend_child);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![pick_repo_folder])
        .setup(move |app| {
            let url = app.config().build.dev_url.clone().ok_or("Missing devUrl")?;
            let port = url.port().unwrap_or(5186);

            if let Some(child) = spawn_bundled_backend(app, port).map_err(std::io::Error::other)? {
                if let Ok(mut guard) = backend_setup.lock() {
                    *guard = Some(child);
                }
            }

            let origin = url.origin();
            if let Err(err) = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("CrewDeck")
                .decorations(false)
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 680.0)
                .on_navigation(move |target| target.origin() == origin)
                .build()
            {
                stop_child(&backend_setup);
                return Err(err.into());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("CrewDeck desktop failed to start");

    app.run(move |_, event| {
        if let RunEvent::Exit = event {
            stop_child(&backend_exit);
        }
    });
}
