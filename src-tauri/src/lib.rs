use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct BackendState(Mutex<Option<Child>>);

fn resolve_backend_script(app: &tauri::App) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("resources").join("backend.mjs");
        if bundled.exists() {
            return bundled;
        }
        let flat = res_dir.join("backend.mjs");
        if flat.exists() {
            return flat;
        }
    }
    PathBuf::from("launcher.js")
}

fn spawn_backend(script: PathBuf) -> Result<(Child, String), String> {
    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .arg("--no-window")
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    // Prevent a black console window from flashing on Windows when launched from Explorer.
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start Gatita Studio backend (requires Node >= 24): {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture backend stdout".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader
            .read_line(&mut line)
            .map_err(|e| format!("Failed reading backend URL: {e}"))?;
        if read == 0 {
            return Err("Backend exited before reporting URL".to_string());
        }
        if let Some(url) = line.trim().strip_prefix("GATITA_DESKTOP_URL=") {
            return Ok((child, url.to_string()));
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BackendState(Mutex::new(None)))
        .setup(|app| {
            let script = resolve_backend_script(app);
            let (child, url) = spawn_backend(script)
                .expect("Unable to launch Gatita Studio backend");

            if let Some(state) = app.try_state::<BackendState>() {
                if let Ok(mut guard) = state.0.lock() {
                    *guard = Some(child);
                }
            }

            if let Some(window) = app.get_webview_window("main") {
                if let Ok(parsed) = url.parse() {
                    let _ = window.navigate(parsed);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Gatita Studio Desktop")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(state) = app_handle.try_state::<BackendState>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut proc) = guard.take() {
                            let _ = proc.kill();
                        }
                    }
                }
            }
        });
}
