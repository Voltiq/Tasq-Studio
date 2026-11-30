//! Which processes have a window on the desktop (Task Manager's "Apps"), the
//! window's title, and whether it has stopped responding; and which processes
//! run in efficiency mode.

use crate::procs::RawProc;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Default)]
pub struct AppWindow {
    pub title: String,
    pub hung: bool,
}

#[derive(Default)]
pub struct WindowScan;

impl WindowScan {
    /// Top-level windows a person would call an app: visible, not owned by another window, not a tool
    /// window, not hidden by the shell (cloaked), with a title. The first one per process wins.
    #[cfg(windows)]
    pub fn scan(&mut self) -> HashMap<u32, AppWindow> {
        use windows_sys::Win32::Foundation::{HWND, LPARAM};
        use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
        use windows_sys::Win32::UI::WindowsAndMessaging::*;

        unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> i32 {
            let out = &mut *(lparam as *mut HashMap<u32, AppWindow>);
            if IsWindowVisible(hwnd) == 0 || !GetWindow(hwnd, GW_OWNER).is_null() {
                return 1;
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if ex & WS_EX_TOOLWINDOW != 0 {
                return 1;
            }
            let mut cloaked = 0u32;
            DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, 4);
            if cloaked != 0 {
                return 1;
            }
            let mut buf = [0u16; 256];
            let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if n <= 0 {
                return 1;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || out.contains_key(&pid) {
                return 1;
            }
            out.insert(pid, AppWindow { title: String::from_utf16_lossy(&buf[..n as usize]), hung: IsHungAppWindow(hwnd) != 0 });
            1
        }

        let mut out: HashMap<u32, AppWindow> = HashMap::new();
        unsafe { EnumWindows(Some(each), &mut out as *mut _ as LPARAM) };
        // Tasq Studio's own window is an app too, but it never needs to say so twice.
        out
    }

    #[cfg(not(windows))]
    pub fn scan(&mut self) -> HashMap<u32, AppWindow> {
        HashMap::new()
    }
}

/// Efficiency mode (EcoQoS) is per process and needs a handle to read, so
/// handles are kept open while a process runs and the state is read every
/// few ticks rather than every tick.
#[derive(Default)]
pub struct EcoCheck {
    #[cfg(windows)]
    handles: HashMap<u32, (i64, Option<crate::procs::Handle>)>,
    found: HashSet<u32>,
    ticks: u32,
}

impl EcoCheck {
    pub fn check(&mut self, procs: &[RawProc]) -> HashSet<u32> {
        self.ticks += 1;
        if self.ticks % 5 != 1 {
            return self.found.clone();
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Threading::{
                GetProcessInformation, ProcessPowerThrottling, PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
            };
            let mut alive = HashSet::with_capacity(procs.len());
            self.found.clear();
            for p in procs {
                if p.pid <= 4 {
                    continue;
                }
                alive.insert(p.pid);
                let entry = self.handles.entry(p.pid).or_insert((p.create_time, None));
                if entry.0 != p.create_time || entry.1.is_none() && entry.0 != -1 {
                    let h = crate::procs::open(p.pid, windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION);
                    // -1 marks "tried and refused", so a protected process isn't retried every time.
                    *entry = (if h.is_some() { p.create_time } else { -1 }, h);
                }
                let Some(h) = &entry.1 else { continue };
                let mut s = PROCESS_POWER_THROTTLING_STATE { Version: 1, ControlMask: 0, StateMask: 0 };
                let ok = unsafe {
                    GetProcessInformation(h.0, ProcessPowerThrottling, &mut s as *mut _ as *mut _, std::mem::size_of_val(&s) as u32)
                };
                if ok != 0
                    && s.ControlMask & PROCESS_POWER_THROTTLING_EXECUTION_SPEED != 0
                    && s.StateMask & PROCESS_POWER_THROTTLING_EXECUTION_SPEED != 0
                {
                    self.found.insert(p.pid);
                }
            }
            self.handles.retain(|pid, _| alive.contains(pid));
        }
        #[cfg(not(windows))]
        let _ = procs;
        self.found.clone()
    }
}
