//! Network use per process. Windows keeps no per-process byte counters, so
//! this listens to the `Microsoft-Windows-Kernel-Network` event provider, as
//! Task Manager and Resource Monitor do: every TCP and UDP send and receive
//! carries the process ID and the size. Starting such a session needs
//! administrator rights (or the Performance Log Users group); without them
//! the column says why it's empty.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::OnceLock;

const SESSION: &str = "Tasq Studio Network";

/// Bytes per PID since the last `take_rates`.
fn totals() -> &'static Mutex<HashMap<u32, u64>> {
    static T: OnceLock<Mutex<HashMap<u32, u64>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Send and receive events of the kernel network provider: TCP and UDP, IPv4 and IPv6.
pub const NET_EVENTS: [u16; 8] = [10, 11, 26, 27, 42, 43, 58, 59];

/// Reads (pid, bytes) from an event's payload, which starts with the PID and the size, both 32-bit.
pub fn parse_payload(id: u16, data: &[u8]) -> Option<(u32, u32)> {
    if !NET_EVENTS.contains(&id) || data.len() < 8 {
        return None;
    }
    Some((u32::from_le_bytes(data[0..4].try_into().ok()?), u32::from_le_bytes(data[4..8].try_into().ok()?)))
}

pub struct NetTrace {
    pub running: bool,
    pub error: Option<String>,
}

impl NetTrace {
    pub fn start() -> Self {
        match imp::start() {
            Ok(()) => NetTrace { running: true, error: None },
            Err(e) => NetTrace { running: false, error: Some(e) },
        }
    }

    /// Bytes per second per PID since the last call.
    pub fn take_rates(&mut self, dt: f64) -> HashMap<u32, u64> {
        if !self.running {
            return HashMap::new();
        }
        let mut t = totals().lock();
        let out = if dt > 0.0 { t.iter().map(|(&pid, &b)| (pid, (b as f64 / dt) as u64)).collect() } else { HashMap::new() };
        t.clear();
        out
    }
}

/// Stops the session; called when the app exits, since Windows would keep it running otherwise.
pub fn stop() {
    imp::stop();
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows_sys::core::GUID;
    use windows_sys::Win32::System::Diagnostics::Etw::*;

    const PROVIDER: GUID = GUID::from_u128(0x7dd42a49_5329_4832_8dfd_43d979153a88);
    const KEYWORDS: u64 = 0x10 | 0x20; // IPv4 | IPv6

    /// EVENT_TRACE_PROPERTIES followed by room for the session's name.
    fn properties() -> Vec<u64> {
        let size = std::mem::size_of::<EVENT_TRACE_PROPERTIES>() + 1024;
        let mut buf = vec![0u64; size / 8 + 1];
        let p = buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES;
        unsafe {
            (*p).Wnode.BufferSize = size as u32;
            (*p).Wnode.Flags = WNODE_FLAG_TRACED_GUID;
            (*p).Wnode.ClientContext = 1; // QPC timestamps
            (*p).LogFileMode = EVENT_TRACE_REAL_TIME_MODE;
            (*p).BufferSize = 64; // KB
            (*p).MinimumBuffers = 4;
            (*p).MaximumBuffers = 16;
            (*p).FlushTimer = 1; // seconds
            (*p).LoggerNameOffset = std::mem::size_of::<EVENT_TRACE_PROPERTIES>() as u32;
        }
        buf
    }

    unsafe extern "system" fn on_event(record: *mut EVENT_RECORD) {
        let r = &*record;
        let id = r.EventHeader.EventDescriptor.Id;
        if r.UserData.is_null() {
            return;
        }
        let data = std::slice::from_raw_parts(r.UserData as *const u8, r.UserDataLength as usize);
        if let Some((pid, size)) = parse_payload(id, data) {
            *totals().lock().entry(pid).or_default() += size as u64;
        }
    }

    pub fn stop() {
        let name = crate::procs::wide(SESSION);
        let mut props = properties();
        unsafe {
            ControlTraceW(CONTROLTRACE_HANDLE { Value: 0 }, name.as_ptr(), props.as_mut_ptr() as *mut _, EVENT_TRACE_CONTROL_STOP);
        }
    }

    pub fn start() -> Result<(), String> {
        let name = crate::procs::wide(SESSION);
        let mut handle = CONTROLTRACE_HANDLE { Value: 0 };
        let mut props = properties();
        let mut r = unsafe { StartTraceW(&mut handle, name.as_ptr(), props.as_mut_ptr() as *mut _) };
        if r == 183 {
            // ERROR_ALREADY_EXISTS: left over from a copy that didn't close cleanly.
            stop();
            props = properties();
            r = unsafe { StartTraceW(&mut handle, name.as_ptr(), props.as_mut_ptr() as *mut _) };
        }
        if r != 0 {
            return Err(if r == 5 { "Needs administrator rights".into() } else { std::io::Error::from_raw_os_error(r as i32).to_string() });
        }
        let r = unsafe { EnableTraceEx2(handle, &PROVIDER, EVENT_CONTROL_CODE_ENABLE_PROVIDER, 4, KEYWORDS, 0, 0, std::ptr::null()) };
        if r != 0 {
            stop();
            return Err(std::io::Error::from_raw_os_error(r as i32).to_string());
        }
        let mut logfile: EVENT_TRACE_LOGFILEW = unsafe { std::mem::zeroed() };
        let mut name_buf = name.clone();
        logfile.LoggerName = name_buf.as_mut_ptr();
        logfile.Anonymous1.ProcessTraceMode = PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        logfile.Anonymous2.EventRecordCallback = Some(on_event);
        let trace = unsafe { OpenTraceW(&mut logfile) };
        if trace.Value == u64::MAX {
            stop();
            return Err(std::io::Error::last_os_error().to_string());
        }
        std::thread::Builder::new()
            .name("network-events".into())
            .spawn(move || {
                let _keep = name_buf;
                // Blocks, delivering events to `on_event`, until the session stops.
                unsafe {
                    ProcessTrace(&trace, 1, std::ptr::null(), std::ptr::null());
                    CloseTrace(trace);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn start() -> Result<(), String> {
        Err("Only on Windows".into())
    }
    pub fn stop() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payloads() {
        let mut d = 1234u32.to_le_bytes().to_vec();
        d.extend_from_slice(&1500u32.to_le_bytes());
        d.extend_from_slice(&[0; 16]);
        assert_eq!(parse_payload(10, &d), Some((1234, 1500)));
        assert_eq!(parse_payload(59, &d), Some((1234, 1500)));
        assert_eq!(parse_payload(12, &d), None, "connect events carry no data");
        assert_eq!(parse_payload(11, &d[..6]), None);
    }

    /// As administrator: `cargo test --lib etw::tests::counts_traffic -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn counts_traffic() {
        let mut t = NetTrace::start();
        assert!(t.running, "{:?}", t.error);
        std::thread::sleep(std::time::Duration::from_secs(2));
        // Some traffic of our own: a loopback connection.
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let h = std::thread::spawn(move || {
            use std::io::Read;
            let (mut s, _) = l.accept().unwrap();
            let mut b = vec![0u8; 1 << 20];
            while s.read(&mut b).unwrap_or(0) > 0 {}
        });
        {
            use std::io::Write;
            let mut c = std::net::TcpStream::connect(addr).unwrap();
            c.write_all(&vec![7u8; 4 << 20]).unwrap();
        }
        h.join().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(2));
        let rates = t.take_rates(1.0);
        println!("{} processes with traffic; ours: {:?}", rates.len(), rates.get(&std::process::id()));
        stop();
        assert!(rates.get(&std::process::id()).copied().unwrap_or(0) > 1 << 20);
    }

    #[test]
    fn rates_reset_each_time() {
        totals().lock().insert(42, 2000);
        let mut t = NetTrace { running: true, error: None };
        assert_eq!(t.take_rates(2.0).get(&42), Some(&1000));
        assert!(t.take_rates(1.0).is_empty());
    }
}
