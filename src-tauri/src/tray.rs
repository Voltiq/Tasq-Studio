//! The notification-area icon: live CPU and memory in its tooltip, a click
//! brings the window back, and its menu opens the window, mini mode, or quits.
//! Also "start with Windows", which starts Tasq Studio hidden in the tray.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub const HIDDEN_FLAG: &str = "--hidden";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "Tasq Studio";

/// Menu texts, in the interface's language (set at start).
pub struct Labels {
    pub show: String,
    pub mini: String,
    pub quit: String,
}

pub fn menu(app: &AppHandle, labels: &Labels) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", &labels.show, true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", &labels.mini, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", &labels.quit, true, None::<&str>)?;
    Menu::with_items(app, &[&show, &mini, &PredefinedMenuItem::separator(app)?, &quit])
}

pub fn build(app: &AppHandle, labels: &Labels, on_show: impl Fn(&AppHandle) + Send + Sync + Clone + 'static) -> tauri::Result<TrayIcon> {
    let menu = menu(app, labels)?;
    let on_click = on_show.clone();
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("the app has an icon"))
        .tooltip("Tasq Studio")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, e| match e.id.as_ref() {
            "show" => on_show(app),
            "mini" => {
                on_show(app);
                let _ = app.emit("mini-mode", true);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(move |tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                on_click(tray.app_handle());
            }
        })
        .build(app)
}

pub fn hide_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

/// Whether Tasq Studio starts at sign-in (a value under the user's Run key).
pub fn autostart() -> bool {
    #[cfg(windows)]
    {
        crate::system::registry_string(windows_sys::Win32::System::Registry::HKEY_CURRENT_USER, RUN_KEY, RUN_VALUE).is_some()
    }
    #[cfg(not(windows))]
    false
}

pub fn set_autostart(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Registry::*;
        let key = crate::procs::wide(RUN_KEY);
        let name = crate::procs::wide(RUN_VALUE);
        let mut k: HKEY = std::ptr::null_mut();
        let r = RegOpenKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, KEY_SET_VALUE, &mut k);
        if r != 0 {
            return Err(std::io::Error::from_raw_os_error(r as i32).to_string());
        }
        let r = if on {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let cmd = crate::procs::wide(&format!("\"{}\" {HIDDEN_FLAG}", exe.display()));
            RegSetValueExW(k, name.as_ptr(), 0, REG_SZ, cmd.as_ptr() as *const u8, (cmd.len() * 2) as u32)
        } else {
            let r = RegDeleteValueW(k, name.as_ptr());
            if r == 2 { 0 } else { r } // Already gone is fine.
        };
        RegCloseKey(k);
        if r != 0 {
            return Err(std::io::Error::from_raw_os_error(r as i32).to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("Only on Windows".into())
    }
}
