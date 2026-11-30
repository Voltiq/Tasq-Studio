//! Windows services: listing with status and PID (one call), their
//! configuration (start type, account, description; read once per service
//! and cached), and starting, stopping and restarting them.

use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub name: String,
    pub display: String,
    pub description: String,
    pub status: &'static str,
    pub start_type: &'static str,
    pub pid: u32,
    pub group: String,
    pub path: String,
    pub account: String,
}

#[derive(Clone, Default)]
struct Config {
    description: String,
    start_type: &'static str,
    path: String,
    account: String,
}

fn cache() -> &'static Mutex<HashMap<String, Config>> {
    static C: std::sync::OnceLock<Mutex<HashMap<String, Config>>> = std::sync::OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn status_name(state: u32) -> &'static str {
    match state {
        1 => "stopped",
        2 => "starting",
        3 => "stopping",
        4 => "running",
        5 | 6 => "other",
        7 => "paused",
        _ => "other",
    }
}

pub fn start_type_name(start: u32, delayed: bool) -> &'static str {
    match start {
        0 => "boot",
        1 => "system",
        2 if delayed => "delayed",
        2 => "auto",
        3 => "manual",
        4 => "disabled",
        _ => "other",
    }
}

/// "C:\Windows\system32\svchost.exe -k netsvcs -p" → "netsvcs".
pub fn group_of(path: &str) -> String {
    let parts: Vec<&str> = path.split_whitespace().collect();
    parts.iter().position(|p| p.eq_ignore_ascii_case("-k")).and_then(|i| parts.get(i + 1)).map(|s| s.to_string()).unwrap_or_default()
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::procs::wide;
    use windows_sys::Win32::System::Services::*;

    pub struct H(pub SC_HANDLE);
    impl Drop for H {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseServiceHandle(self.0) };
            }
        }
    }

    pub fn manager(access: u32) -> Result<H, String> {
        let h = unsafe { OpenSCManagerW(std::ptr::null(), std::ptr::null(), access) };
        if h.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(H(h))
    }

    pub unsafe fn text(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut n = 0;
        while *p.add(n) != 0 {
            n += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
    }

    pub fn config(scm: &H, name: &str) -> Config {
        let n = wide(name);
        let s = unsafe { OpenServiceW(scm.0, n.as_ptr(), SERVICE_QUERY_CONFIG) };
        if s.is_null() {
            return Config::default();
        }
        let s = H(s);
        let mut c = Config::default();
        let mut buf = vec![0u64; 1024];
        let mut need = 0u32;
        unsafe {
            if QueryServiceConfigW(s.0, buf.as_mut_ptr() as *mut QUERY_SERVICE_CONFIGW, (buf.len() * 8) as u32, &mut need) != 0 {
                let q = &*(buf.as_ptr() as *const QUERY_SERVICE_CONFIGW);
                c.path = text(q.lpBinaryPathName);
                c.account = text(q.lpServiceStartName);
                let mut delayed = [0u32; 2];
                let mut n2 = 0u32;
                let is_delayed = q.dwStartType == 2
                    && QueryServiceConfig2W(s.0, SERVICE_CONFIG_DELAYED_AUTO_START_INFO, delayed.as_mut_ptr() as *mut u8, 8, &mut n2) != 0
                    && delayed[0] != 0;
                c.start_type = start_type_name(q.dwStartType, is_delayed);
            }
            let mut d = vec![0u64; 1024];
            if QueryServiceConfig2W(s.0, SERVICE_CONFIG_DESCRIPTION, d.as_mut_ptr() as *mut u8, (d.len() * 8) as u32, &mut need) != 0 {
                let p = *(d.as_ptr() as *const *const u16);
                c.description = text(p);
            }
        }
        c
    }

    pub fn list() -> Result<Vec<Service>, String> {
        let scm = manager(SC_MANAGER_CONNECT | SC_MANAGER_ENUMERATE_SERVICE)?;
        let mut need = 0u32;
        let mut count = 0u32;
        let mut resume = 0u32;
        // At most 256 KB per call (larger buffers fail with "the stub received bad data").
        let mut buf: Vec<u64> = vec![0; 8 * 1024];
        let mut out = Vec::new();
        loop {
            let ok = unsafe {
                EnumServicesStatusExW(
                    scm.0,
                    SC_ENUM_PROCESS_INFO,
                    SERVICE_WIN32,
                    SERVICE_STATE_ALL,
                    buf.as_mut_ptr() as *mut u8,
                    (buf.len() * 8) as u32,
                    &mut need,
                    &mut count,
                    &mut resume,
                    std::ptr::null(),
                )
            };
            // ERROR_MORE_DATA: this batch is in the buffer, more follow.
            let more = ok == 0 && std::io::Error::last_os_error().raw_os_error() == Some(234);
            if ok == 0 && !more {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let items = unsafe { std::slice::from_raw_parts(buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW, count as usize) };
            let mut configs = cache().lock();
            for e in items {
                let name = unsafe { text(e.lpServiceName) };
                let cfg = configs.entry(name.clone()).or_insert_with(|| config(&scm, &name)).clone();
                let st = e.ServiceStatusProcess;
                out.push(Service {
                    display: unsafe { text(e.lpDisplayName) },
                    status: status_name(st.dwCurrentState),
                    pid: st.dwProcessId,
                    group: group_of(&cfg.path),
                    start_type: if cfg.start_type.is_empty() { "other" } else { cfg.start_type },
                    description: cfg.description,
                    path: cfg.path,
                    account: cfg.account,
                    name,
                });
            }
            if !more {
                break;
            }
            if need as usize > buf.len() * 8 {
                buf = vec![0; (need as usize / 8 + 1).min(32 * 1024)];
            }
        }
        Ok(out)
    }

    fn denied(e: std::io::Error) -> String {
        if e.raw_os_error() == Some(5) {
            "Access denied: starting and stopping services needs administrator rights.".into()
        } else {
            e.to_string()
        }
    }

    fn open(name: &str, access: u32) -> Result<(H, H), String> {
        let scm = manager(SC_MANAGER_CONNECT)?;
        let n = wide(name);
        let s = unsafe { OpenServiceW(scm.0, n.as_ptr(), access) };
        if s.is_null() {
            return Err(denied(std::io::Error::last_os_error()));
        }
        Ok((scm, H(s)))
    }

    fn state(s: &H) -> u32 {
        let mut st: SERVICE_STATUS_PROCESS = unsafe { std::mem::zeroed() };
        let mut need = 0u32;
        unsafe {
            QueryServiceStatusEx(s.0, SC_STATUS_PROCESS_INFO, &mut st as *mut _ as *mut u8, std::mem::size_of_val(&st) as u32, &mut need);
        }
        st.dwCurrentState
    }

    pub fn start(name: &str) -> Result<(), String> {
        let (_m, s) = open(name, SERVICE_START | SERVICE_QUERY_STATUS)?;
        if unsafe { StartServiceW(s.0, 0, std::ptr::null()) } == 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() != Some(1056) {
                return Err(denied(e)); // 1056: already running
            }
        }
        Ok(())
    }

    pub fn stop(name: &str, wait: bool) -> Result<(), String> {
        let (_m, s) = open(name, SERVICE_STOP | SERVICE_QUERY_STATUS)?;
        let mut st: SERVICE_STATUS = unsafe { std::mem::zeroed() };
        if unsafe { ControlService(s.0, SERVICE_CONTROL_STOP, &mut st) } == 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() != Some(1062) {
                return Err(denied(e)); // 1062: not running
            }
        }
        if wait {
            for _ in 0..150 {
                if state(&s) == 1 {
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            return Err("The service didn't stop within 15 seconds.".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
pub use win::{list, start, stop};

#[cfg(windows)]
pub fn restart(name: &str) -> Result<(), String> {
    stop(name, true)?;
    start(name)
}

#[cfg(not(windows))]
pub fn list() -> Result<Vec<Service>, String> {
    Ok(Vec::new())
}
#[cfg(not(windows))]
pub fn start(_: &str) -> Result<(), String> {
    Err("Only on Windows".into())
}
#[cfg(not(windows))]
pub fn stop(_: &str, _: bool) -> Result<(), String> {
    Err("Only on Windows".into())
}
#[cfg(not(windows))]
pub fn restart(_: &str) -> Result<(), String> {
    Err("Only on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(group_of(r"C:\WINDOWS\system32\svchost.exe -k netsvcs -p"), "netsvcs");
        assert_eq!(group_of(r#""C:\Program Files\x.exe""#), "");
        assert_eq!(start_type_name(2, true), "delayed");
        assert_eq!(status_name(4), "running");
    }

    #[test]
    fn lists_services() {
        let start = std::time::Instant::now();
        let all = list().unwrap();
        println!("{} services in {:?} (first time, with configuration)", all.len(), start.elapsed());
        assert!(all.len() > 50);
        let rpc = all.iter().find(|s| s.name.eq_ignore_ascii_case("RpcSs")).expect("RPC is always there");
        assert_eq!(rpc.status, "running");
        assert!(rpc.pid > 0);
        assert!(!rpc.description.is_empty());
        let again = std::time::Instant::now();
        list().unwrap();
        println!("again in {:?}", again.elapsed());
    }
}
