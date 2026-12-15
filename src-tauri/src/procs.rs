//! Reading every process in one call, and the details of one process that
//! never change while it runs (path, user, description), looked up once.

use crate::nt::*;
use std::collections::HashMap;
use std::ffi::c_void;

/// One process from a snapshot: everything that can change from tick to tick.
#[derive(Clone, Debug, Default)]
pub struct RawProc {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    /// 100 ns units since 1601, as Windows keeps it. Together with the PID it names one process.
    pub create_time: i64,
    /// Kernel + user time, 100 ns units.
    pub cpu_time: i64,
    pub threads: u32,
    pub handles: u32,
    pub session: u32,
    pub base_priority: i32,
    pub private_ws: u64,
    pub working_set: u64,
    pub private_bytes: u64,
    pub io_read: u64,
    pub io_write: u64,
    pub io_other: u64,
    pub read_ops: u64,
    pub write_ops: u64,
    /// Every thread is waiting with the reason "Suspended".
    pub suspended: bool,
}

/// Reuses one buffer between snapshots, growing it when Windows asks for more.
pub struct Snapshotter {
    buf: Vec<u64>,
}

impl Default for Snapshotter {
    fn default() -> Self {
        Self { buf: vec![0; 512 * 1024 / 8] }
    }
}

impl Snapshotter {
    #[cfg(windows)]
    pub fn take(&mut self) -> Result<Vec<RawProc>, String> {
        let bytes = self.bytes()?;
        Ok(unsafe { parse(bytes) })
    }

    /// What `SystemProcessInformation` returned: every process, each followed by its threads.
    #[cfg(windows)]
    pub fn bytes(&mut self) -> Result<&[u8], String> {
        loop {
            let mut needed = 0u32;
            let len = (self.buf.len() * 8) as u32;
            let status = unsafe {
                NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION_CLASS, self.buf.as_mut_ptr() as *mut c_void, len, &mut needed)
            };
            if status == STATUS_INFO_LENGTH_MISMATCH || status == STATUS_BUFFER_TOO_SMALL {
                // Room for processes started meanwhile.
                let want = (needed as usize).max(len as usize) + 64 * 1024;
                self.buf = vec![0; want / 8 + 1];
                continue;
            }
            if status < 0 {
                return Err(format!("Windows didn't list the processes (status {status:#x})"));
            }
            return Ok(unsafe { std::slice::from_raw_parts(self.buf.as_ptr() as *const u8, self.buf.len() * 8) });
        }
    }

    #[cfg(not(windows))]
    pub fn take(&mut self) -> Result<Vec<RawProc>, String> {
        Err("Only Windows is supported".into())
    }
}

/// Walks the records `SystemProcessInformation` wrote into `bytes`.
///
/// # Safety
/// `bytes` must hold what `NtQuerySystemInformation` returned (or records laid out the same way).
pub unsafe fn parse(bytes: &[u8]) -> Vec<RawProc> {
    let mut out = Vec::with_capacity(400);
    let mut offset = 0usize;
    let head = std::mem::size_of::<SYSTEM_PROCESS_INFORMATION>();
    let thread_size = std::mem::size_of::<SYSTEM_THREAD_INFORMATION>();
    loop {
        if offset + head > bytes.len() {
            break;
        }
        let p = std::ptr::read_unaligned(bytes.as_ptr().add(offset) as *const SYSTEM_PROCESS_INFORMATION);
        let pid = p.UniqueProcessId as u32;
        let name = if p.ImageName.Buffer.is_null() || p.ImageName.Length == 0 {
            match pid {
                0 => "System Idle Process".to_string(),
                _ => "System".to_string(),
            }
        } else {
            let s = std::slice::from_raw_parts(p.ImageName.Buffer, p.ImageName.Length as usize / 2);
            String::from_utf16_lossy(s)
        };
        // A process is suspended when all of its threads are; one with no threads isn't.
        let n = p.NumberOfThreads as usize;
        let mut suspended = n > 0;
        let threads_at = offset + head;
        for i in 0..n {
            let at = threads_at + i * thread_size;
            if at + thread_size > bytes.len() {
                suspended = false;
                break;
            }
            let t = std::ptr::read_unaligned(bytes.as_ptr().add(at) as *const SYSTEM_THREAD_INFORMATION);
            if !(t.ThreadState == THREAD_STATE_WAITING && t.WaitReason == WAIT_REASON_SUSPENDED) {
                suspended = false;
                break;
            }
        }
        out.push(RawProc {
            pid,
            ppid: p.InheritedFromUniqueProcessId as u32,
            name,
            create_time: p.CreateTime,
            cpu_time: p.KernelTime + p.UserTime,
            threads: p.NumberOfThreads,
            handles: p.HandleCount,
            session: p.SessionId,
            base_priority: p.BasePriority,
            private_ws: p.WorkingSetPrivateSize.max(0) as u64,
            working_set: p.WorkingSetSize as u64,
            private_bytes: p.PagefileUsage as u64,
            io_read: p.ReadTransferCount.max(0) as u64,
            io_write: p.WriteTransferCount.max(0) as u64,
            io_other: p.OtherTransferCount.max(0) as u64,
            read_ops: p.ReadOperationCount.max(0) as u64,
            write_ops: p.WriteOperationCount.max(0) as u64,
            suspended,
        });
        if p.NextEntryOffset == 0 {
            break;
        }
        offset += p.NextEntryOffset as usize;
    }
    out
}

/// Windows FILETIME (100 ns since 1601) to milliseconds since 1970.
pub fn filetime_to_unix_ms(ft: i64) -> u64 {
    const EPOCH_DIFF: i64 = 116_444_736_000_000_000;
    if ft <= EPOCH_DIFF {
        0
    } else {
        ((ft - EPOCH_DIFF) / 10_000) as u64
    }
}

/// What never changes while a process runs, looked up once when it appears.
#[derive(Clone, Debug, Default)]
pub struct Details {
    pub path: String,
    pub user: String,
    pub description: String,
    pub company: String,
    pub elevated: bool,
    /// "x64", "x86", "ARM64": the process's own architecture.
    pub arch: &'static str,
    /// Windows stops (blue screen) if it ends.
    pub critical: bool,
}

/// Windows' own processes, which can't be opened by an ordinary user but must never be ended by mistake.
pub const CRITICAL_NAMES: &[&str] = &[
    "System",
    "Registry",
    "Memory Compression",
    "Secure System",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "lsaiso.exe",
];

pub fn is_critical_name(name: &str) -> bool {
    CRITICAL_NAMES.iter().any(|c| c.eq_ignore_ascii_case(name))
}

/// Caches what's the same for every process of one file (version info) or account (name).
#[derive(Default)]
pub struct DetailsCache {
    versions: HashMap<String, (String, String)>,
    accounts: HashMap<Vec<u8>, String>,
}

#[cfg(windows)]
mod win {
    use super::*;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, LookupAccountSidW, TokenElevation, TokenUser, SID_NAME_USE, TOKEN_ELEVATION, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    use windows_sys::Win32::System::Threading::{
        IsProcessCritical, IsWow64Process2, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub struct Handle(pub HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    pub fn open(pid: u32, access: u32) -> Option<Handle> {
        let h = unsafe { OpenProcess(access, 0, pid) };
        (!h.is_null()).then_some(Handle(h))
    }

    pub fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn image_path(h: HANDLE) -> Option<String> {
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
        (ok != 0).then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }

    pub fn command_line(h: HANDLE) -> Option<String> {
        let mut buf = vec![0u64; 4096];
        let mut ret = 0u32;
        let mut status = unsafe {
            NtQueryInformationProcess(h as isize, PROCESS_COMMAND_LINE_INFORMATION, buf.as_mut_ptr() as *mut c_void, (buf.len() * 8) as u32, &mut ret)
        };
        if status == STATUS_INFO_LENGTH_MISMATCH || status == STATUS_BUFFER_TOO_SMALL {
            buf = vec![0u64; ret as usize / 8 + 8];
            status = unsafe {
                NtQueryInformationProcess(h as isize, PROCESS_COMMAND_LINE_INFORMATION, buf.as_mut_ptr() as *mut c_void, (buf.len() * 8) as u32, &mut ret)
            };
        }
        if status < 0 {
            return None;
        }
        let us = unsafe { &*(buf.as_ptr() as *const UNICODE_STRING) };
        if us.Buffer.is_null() {
            return None;
        }
        let s = unsafe { std::slice::from_raw_parts(us.Buffer, us.Length as usize / 2) };
        Some(String::from_utf16_lossy(s))
    }

    fn token_info(token: HANDLE, class: i32) -> Option<Vec<u64>> {
        let mut len = 0u32;
        unsafe { GetTokenInformation(token, class, std::ptr::null_mut(), 0, &mut len) };
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u64; len as usize / 8 + 1];
        let ok = unsafe { GetTokenInformation(token, class, buf.as_mut_ptr() as *mut c_void, len, &mut len) };
        (ok != 0).then_some(buf)
    }

    pub fn user_and_elevation(h: HANDLE, accounts: &mut HashMap<Vec<u8>, String>) -> (Option<String>, bool) {
        let mut token: HANDLE = std::ptr::null_mut();
        if unsafe { OpenProcessToken(h, TOKEN_QUERY, &mut token) } == 0 {
            return (None, false);
        }
        let token = Handle(token);
        let elevated = token_info(token.0, TokenElevation)
            .map(|b| unsafe { (*(b.as_ptr() as *const TOKEN_ELEVATION)).TokenIsElevated != 0 })
            .unwrap_or(false);
        let user = token_info(token.0, TokenUser).and_then(|b| {
            let tu = unsafe { &*(b.as_ptr() as *const TOKEN_USER) };
            let sid = tu.User.Sid;
            // Key the cache by the SID's bytes: its length is 8 + 4 per sub-authority.
            let count = unsafe { *(sid as *const u8).add(1) } as usize;
            let key = unsafe { std::slice::from_raw_parts(sid as *const u8, 8 + 4 * count) }.to_vec();
            if let Some(name) = accounts.get(&key) {
                return Some(name.clone());
            }
            let mut name = vec![0u16; 256];
            let mut domain = vec![0u16; 256];
            let (mut nl, mut dl) = (name.len() as u32, domain.len() as u32);
            let mut use_: SID_NAME_USE = 0;
            let ok = unsafe { LookupAccountSidW(std::ptr::null(), sid, name.as_mut_ptr(), &mut nl, domain.as_mut_ptr(), &mut dl, &mut use_) };
            if ok == 0 {
                return None;
            }
            let n = String::from_utf16_lossy(&name[..nl as usize]);
            accounts.insert(key, n.clone());
            Some(n)
        });
        (user, elevated)
    }

    pub fn arch(h: HANDLE) -> &'static str {
        let (mut process, mut native) = (0u16, 0u16);
        if unsafe { IsWow64Process2(h, &mut process, &mut native) } == 0 {
            return "";
        }
        let m = if process == 0 { native } else { process };
        match m {
            0x014c => "x86",
            0x8664 => "x64",
            0xAA64 => "ARM64",
            0x01c4 => "ARM",
            _ => "",
        }
    }

    pub fn critical(h: HANDLE) -> bool {
        let mut c = 0i32;
        unsafe { IsProcessCritical(h, &mut c) != 0 && c != 0 }
    }

    /// FileDescription and CompanyName from a file's version resource.
    pub fn version_strings(path: &str) -> (String, String) {
        let w = wide(path);
        let mut ignored = 0u32;
        let size = unsafe { GetFileVersionInfoSizeW(w.as_ptr(), &mut ignored) };
        if size == 0 {
            return Default::default();
        }
        let mut data = vec![0u8; size as usize];
        if unsafe { GetFileVersionInfoW(w.as_ptr(), 0, size, data.as_mut_ptr() as *mut c_void) } == 0 {
            return Default::default();
        }
        // The first language listed, else US English with Unicode.
        let mut ptr: *mut c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let sub = wide("\\VarFileInfo\\Translation");
        let mut lang = (0x0409u16, 0x04b0u16);
        if unsafe { VerQueryValueW(data.as_ptr() as *const c_void, sub.as_ptr(), &mut ptr, &mut len) } != 0 && len >= 4 {
            let t = unsafe { std::slice::from_raw_parts(ptr as *const u16, 2) };
            lang = (t[0], t[1]);
        }
        let read = |key: &str| -> String {
            for (l, c) in [lang, (0x0409, 0x04b0), (0x0409, 0x04e4), (0x0000, 0x04b0)] {
                let q = wide(&format!("\\StringFileInfo\\{l:04x}{c:04x}\\{key}"));
                let mut p: *mut c_void = std::ptr::null_mut();
                let mut n = 0u32;
                if unsafe { VerQueryValueW(data.as_ptr() as *const c_void, q.as_ptr(), &mut p, &mut n) } != 0 && n > 0 {
                    let s = unsafe { std::slice::from_raw_parts(p as *const u16, n as usize) };
                    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
                    let v = String::from_utf16_lossy(&s[..end]).trim().to_string();
                    if !v.is_empty() {
                        return v;
                    }
                }
            }
            String::new()
        };
        (read("FileDescription"), read("CompanyName"))
    }

    pub const QUERY: u32 = PROCESS_QUERY_LIMITED_INFORMATION;
}

#[cfg(windows)]
pub use win::{open, version_strings, wide, Handle};

#[cfg(not(windows))]
pub fn version_strings(_path: &str) -> (String, String) {
    Default::default()
}

impl DetailsCache {
    #[cfg(windows)]
    pub fn lookup(&mut self, pid: u32, name: &str) -> Details {
        let mut d = Details { critical: is_critical_name(name), ..Default::default() };
        if pid == 0 || pid == 4 {
            d.user = "SYSTEM".into();
            d.description = if pid == 0 { "Percentage of time the processor is idle".into() } else { "NT Kernel & System".into() };
            d.company = "Microsoft Corporation".into();
            d.critical = pid == 4;
            return d;
        }
        let Some(h) = win::open(pid, win::QUERY) else {
            if d.critical || name.eq_ignore_ascii_case("Registry") || name.eq_ignore_ascii_case("Memory Compression") {
                d.user = "SYSTEM".into();
            }
            return d;
        };
        d.path = win::image_path(h.0).unwrap_or_default();
        let (user, elevated) = win::user_and_elevation(h.0, &mut self.accounts);
        d.user = user.unwrap_or_default();
        d.elevated = elevated;
        d.arch = win::arch(h.0);
        d.critical |= win::critical(h.0);
        if !d.path.is_empty() {
            let key = d.path.to_lowercase();
            let (desc, company) = self.versions.entry(key).or_insert_with(|| win::version_strings(&d.path)).clone();
            d.description = desc;
            d.company = company;
        }
        d
    }

    #[cfg(not(windows))]
    pub fn lookup(&mut self, _pid: u32, name: &str) -> Details {
        Details { critical: is_critical_name(name), ..Default::default() }
    }
}

/// The command line of a running process, read when asked for (it can be long).
#[cfg(windows)]
pub fn command_line(pid: u32) -> Option<String> {
    let h = win::open(pid, win::QUERY)?;
    win::command_line(h.0)
}

#[cfg(not(windows))]
pub fn command_line(_pid: u32) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_finds_this_process() {
        let mut s = Snapshotter::default();
        let procs = s.take().expect("snapshot");
        assert!(procs.len() > 10, "a running Windows has more than 10 processes");
        let me = std::process::id();
        let p = procs.iter().find(|p| p.pid == me).expect("this test process is listed");
        assert!(p.threads >= 1);
        assert!(p.private_ws > 0 && p.working_set >= p.private_ws);
        assert!(p.create_time > 0);
        assert!(!p.suspended);
        assert!(procs.iter().any(|p| p.pid == 4 && p.name == "System"));
    }

    #[test]
    fn details_of_this_process() {
        let mut cache = DetailsCache::default();
        let d = cache.lookup(std::process::id(), "test.exe");
        assert!(d.path.to_lowercase().ends_with(".exe"), "{}", d.path);
        assert!(!d.user.is_empty());
        assert_eq!(d.arch, "x64");
        assert!(!d.critical);
        assert!(command_line(std::process::id()).is_some());
    }

    #[test]
    fn filetime_conversion() {
        // 2026-01-01T00:00:00Z
        assert_eq!(filetime_to_unix_ms(134_116_992_000_000_000), 1_767_225_600_000);
        assert_eq!(filetime_to_unix_ms(0), 0);
    }

    #[test]
    fn protected_names() {
        assert!(is_critical_name("CSRSS.EXE"));
        assert!(!is_critical_name("notepad.exe"));
    }
}
