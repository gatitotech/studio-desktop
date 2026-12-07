use std::fs;
use std::io::{BufRead, BufReader};
#[cfg(target_os = "macos")]
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
#[cfg(target_os = "macos")]
use std::process::ChildStdin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicUsize;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
#[cfg(not(target_os = "macos"))]
use tauri::{Position, Size};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(target_os = "macos")]
use tauri::{ActivationPolicy, TitleBarStyle};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct BackendState(Mutex<Option<Child>>);

#[cfg(target_os = "macos")]
struct MacOverlayHelper {
    child: Child,
    stdin: ChildStdin,
}

#[cfg(target_os = "macos")]
struct MacOverlayHelperState(Mutex<Option<MacOverlayHelper>>);

struct OverlayState {
    active: AtomicBool,
    generation: AtomicU64,
    suppress_esc_until: AtomicU64,
    global_shortcut_enabled: AtomicBool,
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

fn overlay_debug(msg: &str) {
    if std::env::var_os("GATITA_OVERLAY_DEBUG").is_some() {
        eprintln!("[gatita-overlay] {msg}");
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::temp_dir().join("gatita-overlay-debug.log"))
        {
            let _ = writeln!(f, "{} {msg}", now_ms());
        }
    }
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct MacPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct MacSize {
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Copy, Clone, Debug)]
struct MacRect {
    origin: MacPoint,
    size: MacSize,
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for MacPoint {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for MacSize {
    const ENCODING: objc2::encode::Encoding =
        objc2::encode::Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}

#[cfg(target_os = "macos")]
unsafe impl objc2::encode::Encode for MacRect {
    const ENCODING: objc2::encode::Encoding = objc2::encode::Encoding::Struct(
        "CGRect",
        &[MacPoint::ENCODING, MacSize::ENCODING],
    );
}

#[cfg(target_os = "macos")]
static MACOS_OVERLAY_PANEL: AtomicUsize = AtomicUsize::new(0);

// CGShieldingWindowLevel() + 1 == kCGCursorWindowLevel - 1 (2147483629):
// Locks above Desktop, Fullscreen Spaces, Mission Control, App Switcher (Cmd+Tab),
// Dock, Menu Bar, Spotlight, Notification Center, and Modal sheets, while staying
// just beneath the user's real OS mouse cursor (2147483630).
#[cfg(target_os = "macos")]
const MACOS_OVERLAY_LEVEL: isize = 2_147_483_629;

// CanJoinAllSpaces (1<<0) | Stationary (1<<4) | IgnoresCycle (1<<6)
// | FullScreenAuxiliary (1<<8) | FullScreenDisallowsTiling (1<<12)
// | Auxiliary (1<<17) | CanJoinAllApplications (1<<18)
#[cfg(target_os = "macos")]
const MACOS_OVERLAY_BEHAVIOR: usize =
    (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8) | (1 << 12) | (1 << 17) | (1 << 18);

#[cfg(target_os = "macos")]
unsafe fn primary_macos_screen_frame() -> MacRect {
    let screens: *mut objc2::runtime::AnyObject =
        objc2::msg_send![objc2::class!(NSScreen), screens];
    if !screens.is_null() {
        let count: usize = objc2::msg_send![screens, count];
        if count > 0 {
            let screen: *mut objc2::runtime::AnyObject =
                objc2::msg_send![screens, objectAtIndex: 0usize];
            if !screen.is_null() {
                return objc2::msg_send![screen, frame];
            }
        }
    }
    MacRect {
        origin: MacPoint { x: 0.0, y: 0.0 },
        size: MacSize {
            width: 1440.0,
            height: 900.0,
        },
    }
}

#[cfg(target_os = "macos")]
unsafe fn configure_macos_panel_props(panel: *mut objc2::runtime::AnyObject, frame: MacRect) {
    let cur_frame: MacRect = objc2::msg_send![panel, frame];
    if (cur_frame.origin.x - frame.origin.x).abs() > 0.5
        || (cur_frame.origin.y - frame.origin.y).abs() > 0.5
        || (cur_frame.size.width - frame.size.width).abs() > 0.5
        || (cur_frame.size.height - frame.size.height).abs() > 0.5
    {
        let _: () = objc2::msg_send![panel, setFrame: frame, display: true];
        let cv: *mut objc2::runtime::AnyObject = objc2::msg_send![panel, contentView];
        if !cv.is_null() {
            let bounds = MacRect {
                origin: MacPoint { x: 0.0, y: 0.0 },
                size: frame.size,
            };
            let _: () = objc2::msg_send![cv, setFrame: bounds];
        }
    }
    let _: () = objc2::msg_send![panel, setFloatingPanel: true];
    let _: () = objc2::msg_send![panel, setWorksWhenModal: true];
    let _: () = objc2::msg_send![panel, setBecomesKeyOnlyIfNeeded: true];
    let _: () = objc2::msg_send![panel, setHidesOnDeactivate: false];
    let _: () = objc2::msg_send![panel, setCanHide: false];
    let _: () = objc2::msg_send![panel, setExcludedFromWindowsMenu: true];
    let _: () = objc2::msg_send![panel, setIgnoresMouseEvents: true];
    let _: () = objc2::msg_send![panel, setOpaque: false];
    let _: () = objc2::msg_send![panel, setHasShadow: false];
    let _: () = objc2::msg_send![panel, setMovable: false];
    let _: () = objc2::msg_send![panel, setReleasedWhenClosed: false];
    // NSWindowSharingNone = 0 so Gatita's own screenshots never capture the overlay.
    let _: () = objc2::msg_send![panel, setSharingType: 0usize];
    let clear_color: *mut objc2::runtime::AnyObject =
        objc2::msg_send![objc2::class!(NSColor), clearColor];
    let _: () = objc2::msg_send![panel, setBackgroundColor: clear_color];
    let _: () = objc2::msg_send![panel, setCollectionBehavior: MACOS_OVERLAY_BEHAVIOR];
    let _: () = objc2::msg_send![panel, setLevel: MACOS_OVERLAY_LEVEL];
}

#[cfg(target_os = "macos")]
unsafe fn ensure_macos_overlay_panel(
    tao_ns_window: *mut objc2::runtime::AnyObject,
) -> *mut objc2::runtime::AnyObject {
    let existing = MACOS_OVERLAY_PANEL.load(Ordering::SeqCst);
    if existing != 0 {
        return existing as *mut objc2::runtime::AnyObject;
    }

    let frame = primary_macos_screen_frame();
    // Create a genuine borderless NonactivatingPanel NSPanel (styleMask = 1 << 7) so macOS
    // WindowServer allows it to lock above native Fullscreen Spaces, Mission Control, and
    // App Switcher without ever activating Gatita Studio or stealing user focus/clicks.
    let alloc: *mut objc2::runtime::AnyObject = objc2::msg_send![objc2::class!(NSPanel), alloc];
    let style_mask: usize = 1 << 7; // NSWindowStyleMaskBorderless (0) | NSWindowStyleMaskNonactivatingPanel (128)
    let panel: *mut objc2::runtime::AnyObject = objc2::msg_send![
        alloc,
        initWithContentRect: frame,
        styleMask: style_mask,
        backing: 2usize, // NSBackingStoreBuffered
        defer: false
    ];
    if panel.is_null() {
        overlay_debug("ensure_macos_overlay_panel: NSPanel init failed, falling back to NSWindow");
        return tao_ns_window;
    }

    let title_ns: *mut objc2::runtime::AnyObject = objc2::msg_send![
        objc2::class!(NSString),
        stringWithUTF8String: c"Gatita Computer Overlay".as_ptr()
    ];
    if !title_ns.is_null() {
        let _: () = objc2::msg_send![panel, setTitle: title_ns];
    }

    // Move the Tauri WKWebView container view from tao's regular NSWindow into our NSPanel.
    let content_view: *mut objc2::runtime::AnyObject = objc2::msg_send![tao_ns_window, contentView];
    if !content_view.is_null() {
        let _: *mut objc2::runtime::AnyObject = objc2::msg_send![content_view, retain];
        let empty_alloc: *mut objc2::runtime::AnyObject =
            objc2::msg_send![objc2::class!(NSView), alloc];
        let empty_view: *mut objc2::runtime::AnyObject =
            objc2::msg_send![empty_alloc, initWithFrame: frame];
        let _: () = objc2::msg_send![tao_ns_window, setContentView: empty_view];
        let _: () = objc2::msg_send![empty_view, release];

        let _: () = objc2::msg_send![panel, setContentView: content_view];
        let bounds = MacRect {
            origin: MacPoint { x: 0.0, y: 0.0 },
            size: frame.size,
        };
        let _: () = objc2::msg_send![content_view, setFrame: bounds];
        // NSViewWidthSizable (2) | NSViewHeightSizable (16) = 18
        let _: () = objc2::msg_send![content_view, setAutoresizingMask: 18usize];
        let subviews: *mut objc2::runtime::AnyObject = objc2::msg_send![content_view, subviews];
        if !subviews.is_null() {
            let sub_count: usize = objc2::msg_send![subviews, count];
            for i in 0..sub_count {
                let sv: *mut objc2::runtime::AnyObject =
                    objc2::msg_send![subviews, objectAtIndex: i];
                if !sv.is_null() {
                    let _: () = objc2::msg_send![sv, setFrame: bounds];
                    let _: () = objc2::msg_send![sv, setAutoresizingMask: 18usize];
                }
            }
        }
        let _: () = objc2::msg_send![content_view, release];
    }

    // Keep the original tao NSWindow permanently hidden and click-through.
    let null_sender: *mut objc2::runtime::AnyObject = std::ptr::null_mut();
    let _: () = objc2::msg_send![tao_ns_window, setIgnoresMouseEvents: true];
    let _: () = objc2::msg_send![tao_ns_window, orderOut: null_sender];

    configure_macos_panel_props(panel, frame);
    MACOS_OVERLAY_PANEL.store(panel as usize, Ordering::SeqCst);
    overlay_debug("ensure_macos_overlay_panel: created NonactivatingPanel NSPanel and attached WKWebView");
    panel
}

#[cfg(target_os = "macos")]
fn apply_macos_overlay(win: &WebviewWindow, show: Option<bool>, js_after: Option<String>) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        if let Ok(raw) = win_clone.ns_window() {
            let tao_ns_window = raw as *mut objc2::runtime::AnyObject;
            if tao_ns_window.is_null() {
                overlay_debug("apply_macos_overlay: ns_window was null");
                return;
            }
            unsafe {
                let panel = ensure_macos_overlay_panel(tao_ns_window);
                if show == Some(false) {
                    let null_sender: *mut objc2::runtime::AnyObject = std::ptr::null_mut();
                    let _: () = objc2::msg_send![panel, orderOut: null_sender];
                    overlay_debug("apply_macos_overlay: panel orderOut done");
                } else {
                    let frame = primary_macos_screen_frame();
                    configure_macos_panel_props(panel, frame);
                    if show == Some(true) {
                        let _: () = objc2::msg_send![panel, orderFrontRegardless];
                        let lvl: isize = objc2::msg_send![panel, level];
                        let vis: bool = objc2::msg_send![panel, isVisible];
                        let fr: MacRect = objc2::msg_send![panel, frame];
                        let mask: usize = objc2::msg_send![panel, styleMask];
                        overlay_debug(&format!(
                            "apply_macos_overlay: panel orderFrontRegardless level={lvl} visible={vis} mask={mask} frame={}x{}@{},{}",
                            fr.size.width, fr.size.height, fr.origin.x, fr.origin.y
                        ));
                    } else {
                        let lvl: isize = objc2::msg_send![panel, level];
                        overlay_debug(&format!("apply_macos_overlay: panel configured hidden level={lvl}"));
                    }
                }
            }
        }
        if let Some(script) = js_after {
            if let Err(err) = win_clone.eval(&script) {
                overlay_debug(&format!("apply_macos_overlay eval error: {err}"));
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn keep_macos_overlay_locked(app: AppHandle, generation: u64) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let st = app.state::<OverlayState>();
        if !st.active.load(Ordering::SeqCst) || st.generation.load(Ordering::SeqCst) != generation {
            break;
        }
        if let Some(ov) = app.get_webview_window("computer-overlay") {
            let _ = ov.run_on_main_thread(move || {
                let ptr = MACOS_OVERLAY_PANEL.load(Ordering::SeqCst);
                if ptr == 0 {
                    return;
                }
                let panel = ptr as *mut objc2::runtime::AnyObject;
                unsafe {
                    let frame = primary_macos_screen_frame();
                    configure_macos_panel_props(panel, frame);
                    let _: () = objc2::msg_send![panel, orderFrontRegardless];
                }
            });
        } else {
            break;
        }
    });
}

#[cfg(target_os = "macos")]
fn spawn_macos_overlay_helper() -> Result<MacOverlayHelper, String> {
    let exe = std::env::current_exe().map_err(|e| format!("current_exe failed: {e}"))?;
    let mut cmd = Command::new(exe);
    cmd.arg("--overlay-helper")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn macOS overlay helper: {e}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "failed to open macOS overlay helper stdin".to_string())?;
    overlay_debug(&format!(
        "spawned macOS Accessory overlay helper pid={}",
        child.id()
    ));
    Ok(MacOverlayHelper { child, stdin })
}

#[cfg(target_os = "macos")]
fn ensure_macos_overlay_helper_started(app: &AppHandle) {
    if let Some(state) = app.try_state::<MacOverlayHelperState>() {
        if let Ok(mut guard) = state.0.lock() {
            let needs_spawn = match guard.as_mut() {
                None => true,
                Some(helper) => helper.child.try_wait().ok().flatten().is_some(),
            };
            if needs_spawn {
                match spawn_macos_overlay_helper() {
                    Ok(helper) => *guard = Some(helper),
                    Err(err) => overlay_debug(&err),
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn send_macos_overlay_helper(app: &AppHandle, msg: &serde_json::Value) -> Result<(), String> {
    let line = format!("{}\n", serde_json::to_string(msg).map_err(|e| e.to_string())?);
    let state = app
        .try_state::<MacOverlayHelperState>()
        .ok_or_else(|| "MacOverlayHelperState missing".to_string())?;
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "MacOverlayHelperState lock poisoned".to_string())?;

    for attempt in 0..2 {
        let needs_spawn = match guard.as_mut() {
            None => true,
            Some(helper) => helper.child.try_wait().ok().flatten().is_some(),
        };
        if needs_spawn {
            *guard = Some(spawn_macos_overlay_helper()?);
        }
        if let Some(helper) = guard.as_mut() {
            if helper.stdin.write_all(line.as_bytes()).is_ok() && helper.stdin.flush().is_ok() {
                return Ok(());
            }
            overlay_debug(&format!(
                "overlay helper write failed on attempt {}, respawning",
                attempt + 1
            ));
            let _ = helper.child.kill();
            *guard = None;
        }
    }
    Err("Failed sending command to macOS overlay helper".to_string())
}

#[cfg(target_os = "macos")]
fn kill_macos_overlay_helper(app: &AppHandle) {
    if let Some(state) = app.try_state::<MacOverlayHelperState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut helper) = guard.take() {
                drop(helper.stdin);
                let _ = helper.child.kill();
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn run_macos_overlay_helper() {
    overlay_debug("macOS Accessory overlay helper starting");
    tauri::Builder::default()
        .manage(OverlayState {
            active: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            suppress_esc_until: AtomicU64::new(0),
            global_shortcut_enabled: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![computer_overlay_state])
        .setup(|app| {
            // Accessory activation policy (UIElement, zero Dock icon / Cmd+Tab entry) is required
            // by macOS WindowServer for an NSPanel to lock on top of OTHER apps' native
            // Fullscreen Spaces, Mission Control, and App Switcher.
            app.set_activation_policy(ActivationPolicy::Accessory);
            let ov = ensure_overlay_window(app.handle())?;
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let stdin = std::io::stdin();
                let mut reader = BufReader::new(stdin.lock());
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => {
                            overlay_debug("overlay helper stdin closed -> exiting");
                            app_handle.exit(0);
                            break;
                        }
                        Ok(_) => {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                                continue;
                            };
                            let cmd = val.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
                            let st = app_handle.state::<OverlayState>();
                            match cmd {
                                "start" => {
                                    let generation =
                                        st.generation.fetch_add(1, Ordering::SeqCst) + 1;
                                    st.active.store(true, Ordering::SeqCst);
                                    apply_macos_overlay(
                                        &ov,
                                        Some(true),
                                        Some("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: true });".into()),
                                    );
                                    keep_macos_overlay_locked(app_handle.clone(), generation);
                                }
                                "event" => {
                                    if !st.active.load(Ordering::SeqCst) {
                                        let generation =
                                            st.generation.fetch_add(1, Ordering::SeqCst) + 1;
                                        st.active.store(true, Ordering::SeqCst);
                                        apply_macos_overlay(
                                            &ov,
                                            Some(true),
                                            Some("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: true });".into()),
                                        );
                                        keep_macos_overlay_locked(app_handle.clone(), generation);
                                    }
                                    if let Some(payload) = val.get("payload") {
                                        if let Ok(serialized) = serde_json::to_string(payload) {
                                            let _ = ov.eval(format!(
                                                "window.__gatitaOverlay && window.__gatitaOverlay.handleEvent({});",
                                                serialized
                                            ));
                                        }
                                    }
                                }
                                "stop" => {
                                    st.active.store(false, Ordering::SeqCst);
                                    let generation =
                                        st.generation.fetch_add(1, Ordering::SeqCst) + 1;
                                    let _ = ov.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: false });");
                                    let app_c = app_handle.clone();
                                    let ov_c = ov.clone();
                                    std::thread::spawn(move || {
                                        std::thread::sleep(std::time::Duration::from_millis(260));
                                        let s = app_c.state::<OverlayState>();
                                        if !s.active.load(Ordering::SeqCst)
                                            && s.generation.load(Ordering::SeqCst) == generation
                                        {
                                            apply_macos_overlay(&ov_c, Some(false), None);
                                        }
                                    });
                                }
                                "cancel" => {
                                    st.active.store(false, Ordering::SeqCst);
                                    st.generation.fetch_add(1, Ordering::SeqCst);
                                    let _ = ov.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: false, cancelled: true });");
                                    apply_macos_overlay(&ov, Some(false), None);
                                }
                                _ => {}
                            }
                        }
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Gatita Studio Overlay Helper")
        .run(|_, event| {
            if let RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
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
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        let dir = clean_path(res_dir);
        candidates.push(dir.join("resources").join("backend.mjs"));
        candidates.push(dir.join("backend.mjs"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("resources").join("backend.mjs"));
            if let Some(prefix) = exe_dir.parent() {
                candidates.push(prefix.join("lib").join("gatita-studio").join("resources").join("backend.mjs"));
                candidates.push(prefix.join("lib").join("Gatita Studio").join("resources").join("backend.mjs"));
                candidates.push(prefix.join("lib").join("gatita-studio-desktop").join("resources").join("backend.mjs"));
                candidates.push(prefix.join("share").join("gatita-studio").join("resources").join("backend.mjs"));
            }
        }
    }
    for cand in candidates {
        if cand.exists() {
            return cand;
        }
    }
    PathBuf::from("launcher.js")
}

fn node_major_version(bin: &PathBuf) -> Option<u32> {
    let mut cmd = Command::new(bin);
    cmd.arg("-v").stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let trimmed = text.trim().trim_start_matches('v');
    trimmed.split('.').next()?.parse::<u32>().ok()
}

#[cfg(unix)]
fn collect_versioned_node_bins(dir: PathBuf, sub_path: &[&str], out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|entry| entry.path()))
        .collect();
    // Sort descending so v24.x / v25.x are tested before older versions.
    paths.sort_by(|a, b| b.cmp(a));
    for base in paths {
        let mut candidate = base;
        for seg in sub_path {
            candidate = candidate.join(seg);
        }
        if candidate.exists() {
            out.push(candidate);
        }
    }
}

fn find_node_binary() -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(explicit) = std::env::var("GATITA_NODE_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                candidates.push(p);
            }
        }
    }

    // Check PATH first (preserves user-selected Node in terminal launches).
    if let Some(path_var) = std::env::var_os("PATH") {
        let bin_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(bin_name);
            if p.exists() {
                candidates.push(p);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for candidate in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            let p = PathBuf::from(candidate);
            if p.exists() {
                candidates.push(p);
            }
        }
    }

    // GUI desktop launchers on Linux & macOS do not source ~/.bashrc / ~/.zshrc,
    // so scan nvm, fnm, volta, mise, asdf, homebrew, and system locations.
    #[cfg(unix)]
    {
        if let Ok(home) = std::env::var("HOME") {
            let home_dir = PathBuf::from(&home);
            collect_versioned_node_bins(home_dir.join(".nvm/versions/node"), &["bin", "node"], &mut candidates);
            collect_versioned_node_bins(home_dir.join(".fnm/node-versions"), &["installation", "bin", "node"], &mut candidates);
            collect_versioned_node_bins(home_dir.join(".local/share/fnm/node-versions"), &["installation", "bin", "node"], &mut candidates);
            collect_versioned_node_bins(home_dir.join(".local/share/mise/installs/node"), &["bin", "node"], &mut candidates);
            collect_versioned_node_bins(home_dir.join(".asdf/installs/nodejs"), &["bin", "node"], &mut candidates);
            for user_bin in [
                home_dir.join(".volta/bin/node"),
                home_dir.join(".local/bin/node"),
                home_dir.join(".nodenv/shims/node"),
            ] {
                if user_bin.exists() {
                    candidates.push(user_bin);
                }
            }
        }
        for system_bin in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ] {
            let p = PathBuf::from(system_bin);
            if p.exists() {
                candidates.push(p);
            }
        }
    }

    // Deduplicate while preserving priority order, and strongly prefer Node >= 24
    // (required for built-in node:sqlite).
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut fallback: Option<PathBuf> = None;
    for cand in candidates {
        if seen.iter().any(|s| s == &cand) {
            continue;
        }
        seen.push(cand.clone());
        if let Some(major) = node_major_version(&cand) {
            if major >= 24 {
                return cand;
            }
            if fallback.is_none() {
                fallback = Some(cand);
            }
        }
    }

    fallback.unwrap_or_else(|| PathBuf::from("node"))
}

fn log_startup_error(msg: &str) {
    eprintln!("[gatita-studio-desktop] {msg}");
    let log_path = std::env::temp_dir().join("gatita-studio-desktop.log");
    let _ = fs::write(log_path, format!("{msg}\n"));
}

fn url_encode_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len() * 2);
    for b in html.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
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
        "decorated": cfg!(any(target_os = "macos", target_os = "linux")),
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
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        apply_macos_overlay(win, None, None);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_ignore_cursor_events(true);
        let _ = win.set_always_on_top(true);
        let _ = win.set_visible_on_all_workspaces(true);
        if let Ok(Some(mon)) = app.primary_monitor() {
            let _ = win.set_position(Position::Physical(*mon.position()));
            let _ = win.set_size(Size::Physical(*mon.size()));
        }
    }
}

fn ensure_overlay_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("computer-overlay") {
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
    .background_throttling(BackgroundThrottlingPolicy::Disabled)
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
    overlay_debug("computer_overlay_start invoked");
    let state = app.state::<OverlayState>();
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    state.active.store(true, Ordering::SeqCst);

    #[cfg(target_os = "macos")]
    {
        let _ = generation;
        send_macos_overlay_helper(&app, &serde_json::json!({ "cmd": "start" }))?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = generation;
        let win = ensure_overlay_window(&app)?;
        position_overlay_on_primary(&app, &win);
        let _ = win.show();
        let _ = win.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: true });");
    }

    if state.global_shortcut_enabled.load(Ordering::SeqCst) {
        let esc = escape_shortcut();
        if !app.global_shortcut().is_registered(esc) {
            if let Err(err) = app.global_shortcut().register(esc) {
                overlay_debug(&format!("global shortcut register error: {err}"));
            } else {
                overlay_debug("global shortcut Escape registered");
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn computer_overlay_stop(app: AppHandle) -> Result<(), String> {
    overlay_debug("computer_overlay_stop invoked");
    let state = app.state::<OverlayState>();
    state.active.store(false, Ordering::SeqCst);
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;

    if state.global_shortcut_enabled.load(Ordering::SeqCst) {
        let esc = escape_shortcut();
        if app.global_shortcut().is_registered(esc) {
            let _ = app.global_shortcut().unregister(esc);
        }
    }

    #[cfg(target_os = "macos")]
    {
        let _ = generation;
        let _ = send_macos_overlay_helper(&app, &serde_json::json!({ "cmd": "stop" }));
    }
    #[cfg(not(target_os = "macos"))]
    {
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
    }
    Ok(())
}

#[tauri::command]
async fn computer_overlay_event(app: AppHandle, payload: serde_json::Value) -> Result<(), String> {
    overlay_debug(&format!("computer_overlay_event: {}", payload));
    let state = app.state::<OverlayState>();
    if !state.active.load(Ordering::SeqCst) {
        let _ = computer_overlay_start(app.clone()).await;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = send_macos_overlay_helper(
            &app,
            &serde_json::json!({ "cmd": "event", "payload": payload }),
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(ov) = app.get_webview_window("computer-overlay") {
            if let Ok(serialized) = serde_json::to_string(&payload) {
                let _ = ov.eval(format!(
                    "window.__gatitaOverlay && window.__gatitaOverlay.handleEvent({});",
                    serialized
                ));
            }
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
    #[cfg(target_os = "macos")]
    if std::env::args().any(|a| a == "--overlay-helper") {
        run_macos_overlay_helper();
        return;
    }

    // Work around WebKitGTK 4.1 DMABUF / EGL / Wayland protocol crashes on Linux
    // before GTK/WebKit initializes. Users can still explicitly override this env var.
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            // SAFETY: called at process start before any threads or GTK init.
            #[allow(unused_unsafe)]
            unsafe {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }

    // tauri-plugin-global-shortcut requires X11 on Linux (DISPLAY set). On pure
    // Wayland sessions without XWayland, skip attaching it so the app still opens.
    #[cfg(target_os = "linux")]
    let enable_global_shortcut = std::env::var("DISPLAY")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    #[cfg(not(target_os = "linux"))]
    let enable_global_shortcut = true;

    let mut builder = tauri::Builder::default()
        .manage(BackendState(Mutex::new(None)))
        .manage(OverlayState {
            active: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            suppress_esc_until: AtomicU64::new(0),
            global_shortcut_enabled: AtomicBool::new(enable_global_shortcut),
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.manage(MacOverlayHelperState(Mutex::new(None)));
    }

    if enable_global_shortcut {
        builder = builder.plugin(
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
                        overlay_debug("global shortcut Escape pressed -> cancelling overlay");
                        #[cfg(target_os = "macos")]
                        {
                            let _ = send_macos_overlay_helper(
                                app,
                                &serde_json::json!({ "cmd": "cancel" }),
                            );
                        }
                        #[cfg(not(target_os = "macos"))]
                        {
                            if let Some(ov) = app.get_webview_window("computer-overlay") {
                                let _ = ov.eval("window.__gatitaOverlay && window.__gatitaOverlay.setState({ active: false, cancelled: true });");
                                let _ = ov.hide();
                            }
                        }
                        let _ = app.emit(
                            "gatita-computer-cancel",
                            serde_json::json!({ "reason": "escape" }),
                        );
                    }
                })
                .build(),
        );
    }

    builder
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
            .background_throttling(BackgroundThrottlingPolicy::Disabled)
            .background_color(tauri::window::Color(0, 0, 0, 255));

            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .shadow(true)
                    .decorations(true)
                    .title_bar_style(TitleBarStyle::Overlay)
                    .hidden_title(true);
            }

            #[cfg(target_os = "windows")]
            {
                builder = builder.shadow(true).decorations(false);
            }

            #[cfg(target_os = "linux")]
            {
                builder = builder.decorations(true);
            }

            let window = builder.build()?;
            let _ = window.show();
            let _ = window.set_focus();
            #[cfg(target_os = "macos")]
            ensure_macos_overlay_helper_started(app.handle());
            #[cfg(target_os = "windows")]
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
                    let html_escaped = err
                        .replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;");
                    let html = format!(
                        "<!doctype html><html><body style='margin:0;padding:32px;font-family:monospace;color:#ff6b6b;background:#0f1115;min-height:100vh'><h2>Gatita Studio failed to start</h2><pre style='white-space:pre-wrap;color:#e8e4dc;margin-top:12px'>{html_escaped}</pre><p style='color:#9a958c;margin-top:16px'>Make sure Node.js 24 or newer is installed (or set GATITA_NODE_BIN). Log saved to gatita-studio-desktop.log in your temp directory.</p></body></html>"
                    );
                    let data_url = format!("data:text/html;charset=utf-8,{}", url_encode_html(&html));
                    if let Ok(parsed) = data_url.parse() {
                        let _ = window.navigate(parsed);
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Gatita Studio Desktop")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(st) = app_handle.try_state::<OverlayState>() {
                    if st.global_shortcut_enabled.load(Ordering::SeqCst) {
                        let _ = app_handle.global_shortcut().unregister(escape_shortcut());
                    }
                }
                #[cfg(target_os = "macos")]
                kill_macos_overlay_helper(app_handle);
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
