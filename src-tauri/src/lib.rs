use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, Manager, Position, RunEvent, Size, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct BackendState(Mutex<Option<Child>>);

struct OverlayState {
    active: AtomicBool,
    generation: AtomicU64,
    suppress_esc_until: AtomicU64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn escape_shortcut() -> Shortcut {
    Shortcut::new(None::<Modifiers>, Code::Escape)
}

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

fn position_overlay_on_primary(app: &AppHandle, win: &WebviewWindow) {
    let _ = win.set_ignore_cursor_events(true);
    let _ = win.set_always_on_top(true);
    let _ = win.set_visible_on_all_workspaces(true);
    if let Ok(Some(mon)) = app.primary_monitor() {
        let _ = win.set_position(Position::Physical(*mon.position()));
        let _ = win.set_size(Size::Physical(*mon.size()));
    }
}

fn ensure_overlay_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("computer-overlay") {
        position_overlay_on_primary(app, &existing);
        return Ok(existing);
    }

    let (lx, ly, lw, lh) = if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor().max(1.0);
        let pos = mon.position();
        let sz = mon.size();
        (
            f64::from(pos.x) / scale,
            f64::from(pos.y) / scale,
            f64::from(sz.width) / scale,
            f64::from(sz.height) / scale,
        )
    } else {
        (0.0, 0.0, 1440.0, 900.0)
    };

    let win = WebviewWindowBuilder::new(
        app,
        "computer-overlay",
        WebviewUrl::App("overlay.html".into()),
    )
    .title("Gatita Computer Overlay")
    .position(lx, ly)
    .inner_size(lw, lh)
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .focusable(false)
    .focused(false)
    .shadow(false)
    .resizable(false)
    .visible(false)
    .content_protected(true)
    .build()
    .map_err(|e| e.to_string())?;

    position_overlay_on_primary(app, &win);
    Ok(win)
}

#[tauri::command]
async fn computer_overlay_start(app: AppHandle) -> Result<(), String> {
    let state = app.state::<OverlayState>();
    state.generation.fetch_add(1, Ordering::SeqCst);
    state.active.store(true, Ordering::SeqCst);

    let win = ensure_overlay_window(&app)?;
    position_overlay_on_primary(&app, &win);
    let _ = win.show();

    let esc = escape_shortcut();
    if !app.global_shortcut().is_registered(esc) {
        let _ = app.global_shortcut().register(esc);
    }

    let _ = app.emit(
        "gatita-overlay-state",
        serde_json::json!({ "active": true }),
    );
    let _ = win.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: true });");
    Ok(())
}

#[tauri::command]
async fn computer_overlay_stop(app: AppHandle) -> Result<(), String> {
    let state = app.state::<OverlayState>();
    state.active.store(false, Ordering::SeqCst);
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;

    let esc = escape_shortcut();
    if app.global_shortcut().is_registered(esc) {
        let _ = app.global_shortcut().unregister(esc);
    }

    let _ = app.emit(
        "gatita-overlay-state",
        serde_json::json!({ "active": false }),
    );
    if let Some(ov) = app.get_webview_window("computer-overlay") {
        let _ = ov.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: false });");
    }

    let app_clone = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(260));
        let st = app_clone.state::<OverlayState>();
        if !st.active.load(Ordering::SeqCst) && st.generation.load(Ordering::SeqCst) == generation {
            if let Some(ov) = app_clone.get_webview_window("computer-overlay") {
                let _ = ov.hide();
            }
        }
    });
    Ok(())
}

#[tauri::command]
async fn computer_overlay_event(app: AppHandle, payload: serde_json::Value) -> Result<(), String> {
    let _ = app.emit("gatita-overlay-event", &payload);
    if let Some(ov) = app.get_webview_window("computer-overlay") {
        if let Ok(serialized) = serde_json::to_string(&payload) {
            let _ = ov.eval(format!(
                "window.__gatitaOverlay && window.__gatitaOverlay.handleEvent({});",
                serialized
            ));
        }
    }
    Ok(())
}

#[tauri::command]
fn computer_overlay_suppress_esc(
    state: State<'_, OverlayState>,
    duration_ms: u64,
) -> Result<(), String> {
    let dur = duration_ms.min(5000);
    state
        .suppress_esc_until
        .store(now_ms().saturating_add(dur), Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn computer_overlay_state(state: State<'_, OverlayState>) -> serde_json::Value {
    serde_json::json!({ "active": state.active.load(Ordering::SeqCst) })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BackendState(Mutex::new(None)))
        .manage(OverlayState {
            active: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            suppress_esc_until: AtomicU64::new(0),
        })
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state == ShortcutState::Pressed
                        && shortcut.matches(Modifiers::empty(), Code::Escape)
                    {
                        let state = app.state::<OverlayState>();
                        if !state.active.load(Ordering::SeqCst) {
                            return;
                        }
                        if now_ms() <= state.suppress_esc_until.load(Ordering::SeqCst) {
                            return;
                        }
                        state.active.store(false, Ordering::SeqCst);
                        state.generation.fetch_add(1, Ordering::SeqCst);
                        let _ = app.global_shortcut().unregister(escape_shortcut());
                        let _ = app.emit(
                            "gatita-overlay-state",
                            serde_json::json!({ "active": false, "cancelled": true }),
                        );
                        if let Some(ov) = app.get_webview_window("computer-overlay") {
                            let _ = ov.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: false, cancelled: true });");
                            let _ = ov.hide();
                        }
                        let _ = app.emit(
                            "gatita-computer-cancel",
                            serde_json::json!({ "reason": "escape" }),
                        );
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_window_platform,
            drag_window,
            minimize_window,
            toggle_maximize_window,
            toggle_fullscreen_window,
            get_window_state,
            close_window,
            computer_overlay_start,
            computer_overlay_stop,
            computer_overlay_event,
            computer_overlay_suppress_esc,
            computer_overlay_state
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
            let _ = ensure_overlay_window(app.handle());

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
                let _ = app_handle.global_shortcut().unregister(escape_shortcut());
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
