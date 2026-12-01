//! Inside one process: the modules (DLLs) it has loaded and the handles it
//! holds. Read only when the properties panel asks, never by the sampler.
//!
//! Handle names come from duplicating each handle into Tasq Studio and asking
//! Windows what it points to. Asking for a file's name can block forever (a
//! pipe or folder with a synchronous read waiting on it), so files are named
//! on worker threads with a time limit; a worker that gets stuck is left
//! behind and the rest of the list goes on without that one name.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Module {
    pub name: String,
    pub path: String,
    /// Where it is loaded in the process's memory.
    pub base: u64,
    /// Bytes of address space the image takes.
    pub size: u64,
    pub description: String,
    pub company: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HandleInfo {
    /// The handle's value inside its process, as other tools show it (0x1A4).
    pub value: u64,
    /// Windows' object type: File, Key, Event, Process…
    pub kind: String,
    /// What it points to: a path, a registry key, an object name; empty when unnamed.
    pub name: String,
    pub access: u32,
    /// A Process handle: that process. A Thread handle: the thread's process.
    pub pid: Option<u32>,
    pub tid: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Handles {
    pub list: Vec<HandleInfo>,
    /// False when Windows let us count the handles but not see what they point to.
    pub named: bool,
}

const NEED_ADMIN: &str = "Restart Tasq Studio as administrator to look inside this process.";
const PROTECTED: &str = "Windows protects this process: no app can look inside it.";
const ENDED: &str = "The process has already ended.";
const KERNEL: &str = "This is part of the Windows kernel; it has no modules of its own.";
const NO_MODULES: &str = "Windows lists no modules for this process: it runs without a program file.";

/// `\\?\C:\x` → `C:\x`, `\\?\UNC\srv\share` → `\\srv\share`, `\Device\NamedPipe\x` → `\\.\pipe\x`.
pub fn pretty_path(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = p.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    if let Some(rest) = p.strip_prefix(r"\Device\NamedPipe\") {
        return format!(r"\\.\pipe\{rest}");
    }
    p.to_string()
}

/// `\REGISTRY\MACHINE\…` → `HKLM\…`; the current user's hive → `HKCU\…`; other users → `HKU\…`.
pub fn pretty_key(name: &str, user_sid: &str) -> String {
    let upper = name.to_ascii_uppercase();
    let tail = |n: usize| &name[n..];
    if upper.starts_with(r"\REGISTRY\MACHINE") {
        return format!("HKLM{}", tail(r"\REGISTRY\MACHINE".len()));
    }
    if upper.starts_with(r"\REGISTRY\USER") {
        let rest = tail(r"\REGISTRY\USER".len());
        if !user_sid.is_empty() {
            let sid = format!(r"\{}", user_sid.to_ascii_uppercase());
            let rest_up = rest.to_ascii_uppercase();
            for (suffix, root) in [("_CLASSES", r"HKCU\Software\Classes"), ("", "HKCU")] {
                let head = format!("{sid}{suffix}");
                if rest_up.starts_with(&head) && matches!(rest_up.as_bytes().get(head.len()), None | Some(b'\\')) {
                    return format!("{root}{}", &rest[head.len()..]);
                }
            }
        }
        return format!("HKU{rest}");
    }
    name.to_string()
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::nt::{NtQueryInformationProcess, UNICODE_STRING, STATUS_BUFFER_TOO_SMALL, STATUS_INFO_LENGTH_MISMATCH};
    use crate::procs::{open, version_strings};
    use parking_lot::Mutex;
    use std::collections::{HashMap, VecDeque};
    use std::ffi::c_void;
    use std::sync::{mpsc, Arc, OnceLock};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{CloseHandle, DuplicateHandle, GetLastError, LocalFree, DUPLICATE_SAME_ACCESS, HANDLE, HMODULE};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, GetFinalPathNameByHandleW, FILE_TYPE_DISK};
    use windows_sys::Win32::System::ProcessStatus::{K32EnumProcessModulesEx, K32GetModuleFileNameExW, K32GetModuleInformation, LIST_MODULES_ALL, MODULEINFO};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetProcessId, GetProcessIdOfThread, GetThreadId, OpenProcessToken, PROCESS_DUP_HANDLE, PROCESS_QUERY_INFORMATION,
        PROCESS_VM_READ,
    };

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryObject(handle: HANDLE, class: u32, info: *mut c_void, len: u32, ret_len: *mut u32) -> i32;
    }

    const OBJECT_NAME_INFORMATION: u32 = 1;
    const OBJECT_TYPES_INFORMATION: u32 = 3;
    const PROCESS_HANDLE_INFORMATION: u32 = 51;

    #[repr(C)]
    #[derive(Clone, Copy)]
    #[allow(non_snake_case, non_camel_case_types, dead_code)]
    struct PROCESS_HANDLE_TABLE_ENTRY_INFO {
        HandleValue: usize,
        HandleCount: usize,
        PointerCount: usize,
        GrantedAccess: u32,
        ObjectTypeIndex: u32,
        HandleAttributes: u32,
        Reserved: u32,
    }

    /// Why a process couldn't be opened, in words.
    fn open_error() -> String {
        match unsafe { GetLastError() } {
            87 => ENDED.into(),
            5 if crate::system::is_elevated() => PROTECTED.into(),
            5 => NEED_ADMIN.into(),
            e => std::io::Error::from_raw_os_error(e as i32).to_string(),
        }
    }

    fn versions() -> &'static Mutex<HashMap<String, (String, String)>> {
        static V: OnceLock<Mutex<HashMap<String, (String, String)>>> = OnceLock::new();
        V.get_or_init(Default::default)
    }

    pub fn modules(pid: u32) -> Result<Vec<Module>, String> {
        if pid == 0 || pid == 4 {
            return Err(KERNEL.into());
        }
        let h = open(pid, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ).ok_or_else(open_error)?;
        let mut mods: Vec<HMODULE> = vec![std::ptr::null_mut(); 512];
        let mut tries = 0;
        loop {
            let mut needed = 0u32;
            let bytes = (mods.len() * size_of::<HMODULE>()) as u32;
            if unsafe { K32EnumProcessModulesEx(h.0, mods.as_mut_ptr(), bytes, &mut needed, LIST_MODULES_ALL) } == 0 {
                // A process that is just starting has no module list yet; try again briefly.
                let e = unsafe { GetLastError() };
                tries += 1;
                if e == 299 && tries < 5 {
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                }
                return Err(if e == 299 { NO_MODULES.into() } else { std::io::Error::from_raw_os_error(e as i32).to_string() });
            }
            let n = needed as usize / size_of::<HMODULE>();
            if n > mods.len() {
                mods.resize(n + 64, std::ptr::null_mut());
                continue;
            }
            mods.truncate(n);
            break;
        }
        let mut buf = vec![0u16; 32768];
        let mut out = Vec::with_capacity(mods.len());
        let mut cache = versions().lock();
        for m in mods {
            let len = unsafe { K32GetModuleFileNameExW(h.0, m, buf.as_mut_ptr(), buf.len() as u32) } as usize;
            if len == 0 {
                continue;
            }
            let path = pretty_path(&String::from_utf16_lossy(&buf[..len]));
            let mut info: MODULEINFO = unsafe { std::mem::zeroed() };
            unsafe { K32GetModuleInformation(h.0, m, &mut info, size_of::<MODULEINFO>() as u32) };
            let (description, company) = cache.entry(path.to_lowercase()).or_insert_with(|| version_strings(&path)).clone();
            out.push(Module {
                name: path.rsplit('\\').next().unwrap_or(&path).to_string(),
                base: info.lpBaseOfDll as u64,
                size: info.SizeOfImage as u64,
                path,
                description,
                company,
            });
        }
        Ok(out)
    }

    /// The string inside a UNICODE_STRING that lives in `buf`.
    fn unicode(us: &UNICODE_STRING) -> String {
        if us.Buffer.is_null() || us.Length == 0 {
            return String::new();
        }
        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(us.Buffer, us.Length as usize / 2) })
    }

    /// Asks an ntdll query that reports the size it needs, growing the buffer until it fits.
    fn query(mut call: impl FnMut(*mut c_void, u32, &mut u32) -> i32, start: usize) -> Option<Vec<u64>> {
        let mut buf = vec![0u64; start / 8];
        for _ in 0..8 {
            let mut ret = 0u32;
            let status = call(buf.as_mut_ptr() as *mut c_void, (buf.len() * 8) as u32, &mut ret);
            if status == STATUS_INFO_LENGTH_MISMATCH || status == STATUS_BUFFER_TOO_SMALL || status == 0x8000_0005_u32 as i32 {
                let want = (ret as usize).max(buf.len() * 16) / 8 + 64;
                buf = vec![0u64; want];
                continue;
            }
            return (status >= 0).then_some(buf);
        }
        None
    }

    /// Object type names by type index (File, Key, Event…).
    fn type_names() -> HashMap<u32, String> {
        let mut out = HashMap::new();
        let Some(buf) = query(|p, l, r| unsafe { NtQueryObject(std::ptr::null_mut(), OBJECT_TYPES_INFORMATION, p, l, r) }, 32 * 1024) else {
            return out;
        };
        let base = buf.as_ptr() as *const u8;
        let end = unsafe { base.add(buf.len() * 8) };
        let count = unsafe { *(base as *const u32) } as usize;
        let mut at = unsafe { base.add(8) };
        for i in 0..count {
            if unsafe { at.add(104) } > end {
                break;
            }
            let name = unicode(unsafe { &*(at as *const UNICODE_STRING) });
            // TypeIndex sits at offset 90 of OBJECT_TYPE_INFORMATION; before Windows 8.1 it was the position + 2.
            let index = match unsafe { *at.add(90) } {
                0 => i as u32 + 2,
                n => n as u32,
            };
            out.insert(index, name);
            let max = unsafe { (*(at as *const UNICODE_STRING)).MaximumLength } as usize;
            at = unsafe { at.add(104 + max.div_ceil(8) * 8) };
        }
        out
    }

    fn object_name(h: HANDLE) -> String {
        query(|p, l, r| unsafe { NtQueryObject(h, OBJECT_NAME_INFORMATION, p, l, r) }, 2048)
            .map(|b| unicode(unsafe { &*(b.as_ptr() as *const UNICODE_STRING) }))
            .unwrap_or_default()
    }

    /// A file's path as people know it (C:\…), else Windows' device path. May block: call off the list's thread.
    fn file_name(h: HANDLE) -> String {
        if unsafe { GetFileType(h) } == FILE_TYPE_DISK {
            let mut buf = vec![0u16; 32768];
            let n = unsafe { GetFinalPathNameByHandleW(h, buf.as_mut_ptr(), buf.len() as u32, 0) } as usize;
            if n > 0 && n < buf.len() {
                return pretty_path(&String::from_utf16_lossy(&buf[..n]));
            }
        }
        pretty_path(&object_name(h))
    }

    /// Names files on a few worker threads at once. A name that takes more than
    /// 120 ms means a worker is stuck on a blocked file; the others carry on,
    /// and the stuck one is left to finish (or not) on its own. Takes ownership
    /// of the handles.
    fn name_files(jobs: Vec<(usize, usize)>) -> HashMap<usize, String> {
        const WORKERS: usize = 4;
        const MAX_WORKERS: usize = 16;
        let total = jobs.len();
        let mut out = HashMap::with_capacity(total);
        if total == 0 {
            return out;
        }
        let queue = Arc::new(Mutex::new(VecDeque::from(jobs)));
        let (tx, rx) = mpsc::channel::<(usize, String)>();
        let spawn = || {
            let (queue, tx) = (queue.clone(), tx.clone());
            std::thread::spawn(move || loop {
                let Some((i, h)) = queue.lock().pop_front() else { break };
                let name = file_name(h as HANDLE);
                unsafe { CloseHandle(h as HANDLE) };
                if tx.send((i, name)).is_err() {
                    // Nobody is listening any more: close the rest without naming them.
                    while let Some((_, h)) = queue.lock().pop_front() {
                        unsafe { CloseHandle(h as HANDLE) };
                    }
                    break;
                }
            });
        };
        let mut workers = WORKERS.min(total);
        for _ in 0..workers {
            spawn();
        }
        while out.len() < total {
            match rx.recv_timeout(Duration::from_millis(120)) {
                Ok((i, name)) => {
                    out.insert(i, name);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Every worker still busy is stuck. Whatever they hold stays unnamed.
                    if queue.lock().is_empty() {
                        break;
                    }
                    if workers >= MAX_WORKERS {
                        while let Some((_, h)) = queue.lock().pop_front() {
                            unsafe { CloseHandle(h as HANDLE) };
                        }
                        break;
                    }
                    for _ in 0..WORKERS.min(MAX_WORKERS - workers) {
                        workers += 1;
                        spawn();
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        out
    }

    /// The SID of the user Tasq Studio runs as, for turning \REGISTRY\USER\<sid> into HKCU.
    fn user_sid() -> &'static str {
        static SID: OnceLock<String> = OnceLock::new();
        SID.get_or_init(|| unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return String::new();
            }
            let mut buf = vec![0u64; 64];
            let mut len = 0u32;
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr() as *mut c_void, 512, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return String::new();
            }
            let sid = (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid;
            let mut s: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(sid, &mut s) == 0 {
                return String::new();
            }
            let n = (0..).take_while(|&i| *s.add(i) != 0).count();
            let out = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
            LocalFree(s as *mut c_void);
            out
        })
    }

    pub fn handles(pid: u32) -> Result<Handles, String> {
        if pid == 0 {
            return Err(KERNEL.into());
        }
        let (h, named) = match open(pid, PROCESS_QUERY_INFORMATION | PROCESS_DUP_HANDLE) {
            Some(h) => (h, true),
            None => (open(pid, PROCESS_QUERY_INFORMATION).ok_or_else(open_error)?, false),
        };
        let buf = query(|p, l, r| unsafe { NtQueryInformationProcess(h.0 as isize, PROCESS_HANDLE_INFORMATION, p, l, r) }, 64 * 1024)
            .ok_or_else(|| if crate::system::is_elevated() { PROTECTED.to_string() } else { NEED_ADMIN.to_string() })?;
        let count = buf[0] as usize;
        let entries = unsafe {
            std::slice::from_raw_parts(buf.as_ptr().add(2) as *const PROCESS_HANDLE_TABLE_ENTRY_INFO, count.min((buf.len() - 2) * 8 / 40))
        };
        let types = type_names();
        let sid = user_sid();
        let me = unsafe { GetCurrentProcess() };
        let mut list = Vec::with_capacity(entries.len());
        let mut files = Vec::new();
        for e in entries {
            let kind = types.get(&e.ObjectTypeIndex).cloned().unwrap_or_else(|| format!("Type {}", e.ObjectTypeIndex));
            let mut item = HandleInfo { value: e.HandleValue as u64, kind, name: String::new(), access: e.GrantedAccess, pid: None, tid: None };
            let mut dup: HANDLE = std::ptr::null_mut();
            if named && unsafe { DuplicateHandle(h.0, e.HandleValue as HANDLE, me, &mut dup, 0, 0, DUPLICATE_SAME_ACCESS) } != 0 {
                match item.kind.as_str() {
                    "File" => {
                        files.push((list.len(), dup as usize));
                        dup = std::ptr::null_mut();
                    }
                    "Process" => item.pid = Some(unsafe { GetProcessId(dup) }).filter(|&p| p != 0),
                    "Thread" => {
                        item.tid = Some(unsafe { GetThreadId(dup) }).filter(|&t| t != 0);
                        item.pid = Some(unsafe { GetProcessIdOfThread(dup) }).filter(|_| item.tid.is_some());
                    }
                    // Never named; skip the call.
                    "EtwRegistration" | "IoCompletion" | "TpWorkerFactory" | "WaitCompletionPacket" | "IRTimer" | "Token" => {}
                    "Key" => item.name = pretty_key(&object_name(dup), sid),
                    _ => item.name = object_name(dup),
                }
                if !dup.is_null() {
                    unsafe { CloseHandle(dup) };
                }
            }
            list.push(item);
        }
        for (i, name) in name_files(files) {
            list[i].name = name;
        }
        Ok(Handles { list, named })
    }
}

#[cfg(windows)]
pub use win::{handles, modules};

#[cfg(not(windows))]
pub fn modules(_pid: u32) -> Result<Vec<Module>, String> {
    Err(NO_MODULES.into())
}

#[cfg(not(windows))]
pub fn handles(_pid: u32) -> Result<Handles, String> {
    Err(NEED_ADMIN.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_keys_read_like_windows() {
        assert_eq!(pretty_path(r"\\?\C:\Windows\System32\kernel32.dll"), r"C:\Windows\System32\kernel32.dll");
        assert_eq!(pretty_path(r"\\?\UNC\nas\share\a.txt"), r"\\nas\share\a.txt");
        assert_eq!(pretty_path(r"\Device\NamedPipe\mojo.123"), r"\\.\pipe\mojo.123");
        assert_eq!(pretty_path(r"\Device\Afd"), r"\Device\Afd");
        let sid = "S-1-5-21-1-2-3-1001";
        assert_eq!(pretty_key(r"\REGISTRY\MACHINE\SOFTWARE\Microsoft", sid), r"HKLM\SOFTWARE\Microsoft");
        assert_eq!(pretty_key(r"\REGISTRY\USER\S-1-5-21-1-2-3-1001\Software\X", sid), r"HKCU\Software\X");
        assert_eq!(pretty_key(r"\REGISTRY\USER\S-1-5-21-1-2-3-1001", sid), "HKCU");
        assert_eq!(pretty_key(r"\REGISTRY\USER\S-1-5-21-1-2-3-1001_Classes\CLSID", sid), r"HKCU\Software\Classes\CLSID");
        // A longer SID that starts with ours belongs to someone else.
        assert_eq!(pretty_key(r"\REGISTRY\USER\S-1-5-21-1-2-3-10012\Software", sid), r"HKU\S-1-5-21-1-2-3-10012\Software");
        assert_eq!(pretty_key(r"\REGISTRY\USER\.DEFAULT", sid), r"HKU\.DEFAULT");
    }

    #[cfg(windows)]
    #[test]
    fn lists_its_own_modules_and_handles() {
        let pid = std::process::id();
        let mods = modules(pid).unwrap();
        assert!(mods.iter().any(|m| m.name.eq_ignore_ascii_case("ntdll.dll") && m.size > 0 && m.base > 0));
        assert!(mods.iter().any(|m| m.name.eq_ignore_ascii_case("kernel32.dll") && m.company.contains("Microsoft")));

        // A file and a registry key held open by this test show up by name.
        let dir = std::env::temp_dir().join(format!("tasq-handles-{pid}.txt"));
        let file = std::fs::File::create(&dir).unwrap();
        let hs = handles(pid).unwrap();
        assert!(hs.named);
        let want = pretty_path(&std::fs::canonicalize(&dir).unwrap().to_string_lossy()).to_lowercase();
        assert!(hs.list.iter().any(|h| h.kind == "File" && h.name.to_lowercase() == want), "no handle for {want}");
        assert!(hs.list.iter().any(|h| h.kind == "Key" && h.name.starts_with("HKLM")));
        drop(file);
        let _ = std::fs::remove_file(&dir);

        assert_eq!(modules(4).unwrap_err(), KERNEL);
    }

    /// Every running process, timed: nothing may hang. `cargo test --release survey -- --ignored --nocapture`
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn survey() {
        let procs = crate::procs::Snapshotter::default().take().unwrap();
        let start = std::time::Instant::now();
        let (mut ok, mut err) = (0, 0);
        for p in &procs {
            let t = std::time::Instant::now();
            let m = modules(p.pid);
            let h = handles(p.pid);
            let ms = t.elapsed().as_millis();
            match (&m, &h) {
                (Ok(m), Ok(h)) => {
                    ok += 1;
                    let named = h.list.iter().filter(|x| !x.name.is_empty() || x.pid.is_some()).count();
                    if ms > 150 {
                        println!("{:>6} {:<28} {} modules, {} handles ({} named) in {} ms", p.pid, p.name, m.len(), h.list.len(), named, ms);
                    }
                }
                _ => {
                    err += 1;
                    println!("{:>6} {:<28} {:?} / {:?}", p.pid, p.name, m.as_ref().err(), h.as_ref().map(|h| h.list.len()).err());
                }
            }
        }
        println!("{ok} read, {err} refused, {} ms in all", start.elapsed().as_millis());
    }
}
