#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

use serde::{Deserialize, Serialize};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const HOME_URL: &str = "https://music.youtube.com/";
static BG: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Settings {
    close_to_tray: bool,
    theme: String, // "system" | "light" | "dark"
}
impl Default for Settings {
    fn default() -> Self {
        Self { close_to_tray: true, theme: "system".into() }
    }
}

struct AppState {
    settings: Mutex<Settings>,
    settings_path: PathBuf,
}

/// Atomic write (temp file + rename) so a crash can never leave half a settings file.
fn save(path: &Path, s: &Settings) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(s).unwrap())?;
    fs::rename(tmp, path)
}

/// Portable mode: put a file named `portable` next to the exe and all data lives in ./data.
/// Otherwise the per-user local app-data folder is used.
fn data_root(app: &AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable").exists() || dir.join("portable.txt").exists() {
                return dir.join("data");
            }
        }
    }
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("ytm-lite"))
}

fn theme_of(s: &str) -> Option<Theme> {
    match s {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

/// Background mode: page kills animations and stops rendering, audio keeps playing.
fn set_bg(app: &AppHandle, on: bool) {
    if BG.swap(on, Ordering::SeqCst) == on {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(&format!("window.__ytml&&window.__ytml.bg({on})"));
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    set_bg(app, false);
}

// ---------- commands ----------
#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_close_to_tray(state: tauri::State<'_, AppState>, value: bool) -> Result<(), String> {
    let mut s = state.settings.lock().unwrap();
    s.close_to_tray = value;
    save(&state.settings_path, &s).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    theme: String,
) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_theme(theme_of(&theme));
    }
    let mut s = state.settings.lock().unwrap();
    s.theme = theme;
    save(&state.settings_path, &s).map_err(|e| e.to_string())
}

#[tauri::command]
async fn reset_data(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let ok = app
        .dialog()
        .message("This signs you out and deletes cookies, cache and all app data. Settings return to defaults. Continue?")
        .title("Reset data")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Reset".to_string(), "Cancel".to_string()))
        .blocking_show();
    if !ok {
        return Ok(false);
    }
    let w = app.get_webview_window("main").ok_or("no window")?;
    w.clear_all_browsing_data().map_err(|e| e.to_string())?;
    {
        let mut s = state.settings.lock().unwrap();
        *s = Settings::default();
        save(&state.settings_path, &s).map_err(|e| e.to_string())?;
    }
    let _ = w.set_theme(None);
    w.navigate(HOME_URL.parse().unwrap()).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn win_minimize(w: WebviewWindow) {
    let _ = w.minimize();
}
#[tauri::command]
fn win_toggle_max(w: WebviewWindow) {
    if w.is_maximized().unwrap_or(false) {
        let _ = w.unmaximize();
    } else {
        let _ = w.maximize();
    }
}
#[tauri::command]
fn win_close(w: WebviewWindow) {
    let _ = w.close(); // goes through CloseRequested -> tray logic
}
#[tauri::command]
fn win_drag(w: WebviewWindow) {
    let _ = w.start_dragging();
}

// ---------- setup ----------
fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let root = data_root(&handle);
    fs::create_dir_all(root.join("webview"))?;
    let settings_path = root.join("settings.json");
    let settings: Settings = fs::read(&settings_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let theme = theme_of(&settings.theme);
    app.manage(AppState { settings: Mutex::new(settings), settings_path });

    // Persistent profile (cookies, localStorage, IndexedDB) lives in <root>/webview.
    #[allow(unused_mut)]
    let mut wb = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::External(HOME_URL.parse().unwrap()),
    )
    .title("YouTube Music")
    .inner_size(1100.0, 720.0)
    .min_inner_size(520.0, 400.0)
    .decorations(false)
    .center()
    .data_directory(root.join("webview"))
    .initialization_script(include_str!("../inject.js"));

    #[cfg(windows)]
    {
        // Replaces Tauri's default arg string, so its three defaults are repeated here.
        wb = wb.additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
             --autoplay-policy=no-user-gesture-required \
             --renderer-process-limit=1 \
             --js-flags=--max-old-space-size=192",
        );
    }
    let win = wb.build()?;
    let _ = win.set_theme(theme);

    // Tray exists for as long as the app process does.
    let open = MenuItem::with_id(app, "open", "Open YouTube Music", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit YouTube Music", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .tooltip("YouTube Music")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = ev
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // Must be first: two instances sharing one profile is how cookie data gets corrupted.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_close_to_tray,
            set_theme,
            reset_data,
            win_minimize,
            win_toggle_max,
            win_close,
            win_drag
        ])
        .setup(setup)
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let to_tray = app.state::<AppState>().settings.lock().unwrap().close_to_tray;
                    if to_tray {
                        let _ = window.hide();
                        set_bg(app, true);
                    } else {
                        app.exit(0); // quitting also removes the tray (see RunEvent::Exit)
                    }
                }
                WindowEvent::Resized(_) => {
                    if window.is_minimized().unwrap_or(false) {
                        set_bg(app, true);
                    } else if window.is_visible().unwrap_or(true) {
                        set_bg(app, false);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build app")
        .run(|app, ev| {
            if let RunEvent::Exit = ev {
                let _ = app.remove_tray_by_id("main");
            }
        });
}
