use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, ResizeDirection, RunEvent, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct BackendState(Mutex<Option<Child>>);

/// Strip the Windows `\\?\` verbatim prefix that `Path::canonicalize` / `resource_dir()`
/// adds, because Node.js ESM fails with `EISDIR` when invoked with a `\\?\` script path.
fn clean_path(path: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let s = path.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path
}

fn resolve_backend_script(app: &tauri::App) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let dir = clean_path(res_dir);
        let bundled = dir.join("resources").join("backend.mjs");
        if bundled.exists() {
            return bundled;
        }
        let flat = dir.join("backend.mjs");
        if flat.exists() {
            return flat;
        }
    }
    PathBuf::from("launcher.js")
}

fn find_node_binary() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        for candidate in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return p;
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for candidate in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
        ] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return p;
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        for candidate in [
            "/usr/local/bin/node",
            "/usr/bin/node",
        ] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                return p;
            }
        }
    }
    PathBuf::from("node")
}

fn log_startup_error(msg: &str) {
    let log_path = std::env::temp_dir().join("gatita-studio-desktop.log");
    let _ = fs::write(log_path, format!("{msg}\n"));
}

fn spawn_backend(script: PathBuf) -> Result<(Child, String), String> {
    let node_bin = find_node_binary();
    let mut cmd = Command::new(&node_bin);
    cmd.arg(&script)
        .arg("--no-window")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Prevent a black console window from flashing on Windows when launched from Explorer.
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to start Node.js ({}) with script {}: {e}",
            node_bin.display(),
            script.display()
        )
    })?;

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
            let mut err_text = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                let _ = std::io::Read::read_to_string(&mut stderr, &mut err_text);
            }
            return Err(format!(
                "Backend exited before reporting URL.\nScript: {}\nStderr: {}",
                script.display(),
                err_text.trim()
            ));
        }
        if let Some(url) = line.trim().strip_prefix("GATITA_DESKTOP_URL=") {
            return Ok((child, url.to_string()));
        }
    }
}

#[tauri::command]
fn get_window_platform() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "decorated": cfg!(target_os = "macos"),
    })
}

#[tauri::command]
fn drag_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn start_resize_window(window: tauri::WebviewWindow, direction: String) -> Result<(), String> {
    if window.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    let dir = match direction.as_str() {
        "North" => ResizeDirection::North,
        "South" => ResizeDirection::South,
        "East" => ResizeDirection::East,
        "West" => ResizeDirection::West,
        "NorthEast" => ResizeDirection::NorthEast,
        "NorthWest" => ResizeDirection::NorthWest,
        "SouthEast" => ResizeDirection::SouthEast,
        "SouthWest" => ResizeDirection::SouthWest,
        _ => return Err(format!("Unknown resize direction: {direction}")),
    };
    window.start_resize_dragging(dir).map_err(|e| e.to_string())
}

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_maximize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.is_fullscreen().unwrap_or(false) {
        return window.set_fullscreen(false).map_err(|e| e.to_string());
    }
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn toggle_fullscreen_window(window: tauri::WebviewWindow) -> Result<bool, String> {
    let next = !window.is_fullscreen().unwrap_or(false);
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn get_window_state(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "maximized": window.is_maximized().unwrap_or(false),
        "fullscreen": window.is_fullscreen().unwrap_or(false),
    }))
}

#[tauri::command]
fn close_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BackendState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            get_window_platform,
            drag_window,
            start_resize_window,
            minimize_window,
            toggle_maximize_window,
            toggle_fullscreen_window,
            get_window_state,
            close_window
        ])
        .setup(|app| {
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("Gatita Studio")
            .inner_size(1280.0, 820.0)
            .min_inner_size(680.0, 500.0)
            .center()
            .resizable(true)
            .shadow(true)
            .background_color(tauri::window::Color(0, 0, 0, 255));

            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .decorations(true)
                    .title_bar_style(TitleBarStyle::Overlay)
                    .hidden_title(true);
            }

            #[cfg(not(target_os = "macos"))]
            {
                builder = builder.decorations(false);
            }

            let window = builder.build()?;

            let script = resolve_backend_script(app);
            match spawn_backend(script) {
                Ok((child, url)) => {
                    if let Some(state) = app.try_state::<BackendState>() {
                        if let Ok(mut guard) = state.0.lock() {
                            *guard = Some(child);
                        }
                    }
                    if let Ok(parsed) = url.parse() {
                        let _ = window.navigate(parsed);
                    }
                }
                Err(err) => {
                    log_startup_error(&err);
                    let escaped = err
                        .replace('\\', "\\\\")
                        .replace('`', "\\`")
                        .replace('$', "\\$");
                    let _ = window.eval(&format!(
                        "document.body.innerHTML = `<div style='padding:32px;font-family:monospace;color:#ff6b6b;background:#000;height:100vh'><h2>Gatita Studio failed to start</h2><pre style='white-space:pre-wrap;color:#ececec;margin-top:12px'>{}</pre><p style='color:#8a8a8a;margin-top:16px'>Make sure Node.js >= 24 is installed.</p></div>`;",
                        escaped
                    ));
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
