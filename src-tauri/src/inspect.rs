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
const WINDOWS_NEEDS: &str = "Windows needs this process; closing its handles could stop Windows.";
const NOT_OWN: &str = "Tasq Studio doesn't close its own handles.";
const NO_NAME: &str = "Tasq Studio closes only handles it can name, so it can check what it is closing.";
const GONE: &str = "The handle is already closed.";
const CHANGED: &str = "The handle now points to something else. Read the list again.";
const NOT_CLOSABLE: &str = "The app has marked this handle as one that must not be closed.";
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

    /// The modules of `pid`; `with_versions` also reads each file's description and publisher.
    pub fn modules_of(pid: u32, with_versions: bool) -> Result<Vec<Module>, String> {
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
        let mut cache = with_versions.then(|| versions().lock());
        for m in mods {
            let len = unsafe { K32GetModuleFileNameExW(h.0, m, buf.as_mut_ptr(), buf.len() as u32) } as usize;
            if len == 0 {
                continue;
            }
            let path = pretty_path(&String::from_utf16_lossy(&buf[..len]));
            let mut info: MODULEINFO = unsafe { std::mem::zeroed() };
            unsafe { K32GetModuleInformation(h.0, m, &mut info, size_of::<MODULEINFO>() as u32) };
            let (description, company) = match cache.as_mut() {
                Some(c) => c.entry(path.to_lowercase()).or_insert_with(|| version_strings(&path)).clone(),
                None => Default::default(),
            };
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

    pub fn modules(pid: u32) -> Result<Vec<Module>, String> {
        modules_of(pid, true)
    }

    /// The handle table of an open process.
    fn table(h: HANDLE) -> Option<Vec<PROCESS_HANDLE_TABLE_ENTRY_INFO>> {
        let buf = query(|p, l, r| unsafe { NtQueryInformationProcess(h as isize, PROCESS_HANDLE_INFORMATION, p, l, r) }, 64 * 1024)?;
        let count = buf[0] as usize;
        let entries = unsafe {
            std::slice::from_raw_parts(buf.as_ptr().add(2) as *const PROCESS_HANDLE_TABLE_ENTRY_INFO, count.min((buf.len() - 2) * 8 / 40))
        };
        Some(entries.to_vec())
    }

    /// Closes handle `value` inside `pid`, the process that started at
    /// `started`, but only while it still is a `kind` pointing to `name`:
    /// once closed, a value can be handed out again for something else.
    pub fn close_handle(pid: u32, started: u64, value: u64, kind: &str, name: &str) -> Result<(), String> {
        use windows_sys::Win32::Foundation::DUPLICATE_CLOSE_SOURCE;
        use windows_sys::Win32::System::Threading::IsProcessCritical;
        // OBJ_PROTECT_CLOSE: the app asked Windows to refuse closing it.
        const PROTECT_CLOSE: u32 = 0x1;
        if pid == 0 || pid == 4 {
            return Err(WINDOWS_NEEDS.into());
        }
        if pid == std::process::id() {
            return Err(NOT_OWN.into());
        }
        if name.is_empty() {
            return Err(NO_NAME.into());
        }
        let h = crate::actions::open_checked(pid, started, PROCESS_QUERY_INFORMATION | PROCESS_DUP_HANDLE)?;
        let mut critical = 0i32;
        if unsafe { IsProcessCritical(h.0, &mut critical) } != 0 && critical != 0 {
            return Err(WINDOWS_NEEDS.into());
        }
        let entries = table(h.0).ok_or_else(|| if crate::system::is_elevated() { PROTECTED.to_string() } else { NEED_ADMIN.to_string() })?;
        let entry = entries.iter().find(|e| e.HandleValue as u64 == value).ok_or(GONE)?;
        if type_names().get(&entry.ObjectTypeIndex).map(String::as_str) != Some(kind) {
            return Err(CHANGED.into());
        }
        if entry.HandleAttributes & PROTECT_CLOSE != 0 {
            return Err(NOT_CLOSABLE.into());
        }
        let me = unsafe { GetCurrentProcess() };
        let mut dup: HANDLE = std::ptr::null_mut();
        if unsafe { DuplicateHandle(h.0, value as HANDLE, me, &mut dup, 0, 0, DUPLICATE_SAME_ACCESS) } == 0 {
            return Err(GONE.into());
        }
        let now = match kind {
            // Takes the handle and closes it.
            "File" => name_files(vec![(0, dup as usize)]).remove(&0).unwrap_or_default(),
            _ => {
                let n = if kind == "Key" { pretty_key(&object_name(dup), user_sid()) } else { object_name(dup) };
                unsafe { CloseHandle(dup) };
                n
            }
        };
        if now != name {
            return Err(CHANGED.into());
        }
        if unsafe { DuplicateHandle(h.0, value as HANDLE, std::ptr::null_mut(), std::ptr::null_mut(), 0, 0, DUPLICATE_CLOSE_SOURCE) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(())
    }

    pub fn handles(pid: u32) -> Result<Handles, String> {
        handles_of(pid, None)
    }

    /// The handles of `pid`, only of the types in `only` when it is given (the others aren't named or listed).
    pub fn handles_of(pid: u32, only: Option<&[&str]>) -> Result<Handles, String> {
        if pid == 0 {
            return Err(KERNEL.into());
        }
        let (h, named) = match open(pid, PROCESS_QUERY_INFORMATION | PROCESS_DUP_HANDLE) {
            Some(h) => (h, true),
            None => (open(pid, PROCESS_QUERY_INFORMATION).ok_or_else(open_error)?, false),
        };
        let entries = table(h.0).ok_or_else(|| if crate::system::is_elevated() { PROTECTED.to_string() } else { NEED_ADMIN.to_string() })?;
        let types = type_names();
        let sid = user_sid();
        let me = unsafe { GetCurrentProcess() };
        let mut list = Vec::with_capacity(entries.len());
        let mut files = Vec::new();
        for e in &entries {
            let kind = types.get(&e.ObjectTypeIndex).cloned().unwrap_or_else(|| format!("Type {}", e.ObjectTypeIndex));
            if only.is_some_and(|o| !o.contains(&kind.as_str())) {
                continue;
            }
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
pub use win::{close_handle, handles, handles_of, modules, modules_of};

#[cfg(not(windows))]
pub fn modules(_pid: u32) -> Result<Vec<Module>, String> {
    Err(NO_MODULES.into())
}

#[cfg(not(windows))]
pub fn handles(_pid: u32) -> Result<Handles, String> {
    Err(NEED_ADMIN.into())
}

#[cfg(not(windows))]
pub fn modules_of(_pid: u32, _with_versions: bool) -> Result<Vec<Module>, String> {
    Err(NO_MODULES.into())
}

#[cfg(not(windows))]
pub fn close_handle(_pid: u32, _started: u64, _value: u64, _kind: &str, _name: &str) -> Result<(), String> {
    Err(NEED_ADMIN.into())
}

#[cfg(not(windows))]
pub fn handles_of(_pid: u32, _only: Option<&[&str]>) -> Result<Handles, String> {
    Err(NEED_ADMIN.into())
}

// ----- Find in every process -----

/// Something a process holds that matches a search: a loaded DLL, or a file or key handle.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub pid: u32,
    /// When the process started (ms since 1970), so an ended one isn't mistaken for a new one.
    pub started: u64,
    pub process: String,
    /// "DLL", or the handle's type (File, Key).
    pub kind: String,
    pub name: String,
    pub handle: Option<u64>,
}

/// What a search reports while it runs.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "event", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum FindEvent {
    Progress { done: usize, total: usize },
    Hits { hits: Vec<Hit> },
    Done { searched: usize, skipped: usize, truncated: bool, cancelled: bool },
}

/// Handle types a search looks at: the ones that point to files, folders and registry keys.
const FIND_KINDS: &[&str] = &["File", "Key"];
/// More than this and the search stops: the words are too common to be useful.
pub const MAX_HITS: usize = 2000;

/// The search text as it's compared: trimmed, without surrounding quotes, lower case.
pub fn find_needle(query: &str) -> String {
    query.trim().trim_matches(|c| c == '"' || c == '\'').trim().to_lowercase()
}

/// The modules and handles of one process that match `needle` (lower case).
/// None when Windows let us see neither.
pub fn find_in(pid: u32, needle: &str) -> Option<Vec<(String, String, Option<u64>)>> {
    let mods = modules_of(pid, false);
    let hs = handles_of(pid, Some(FIND_KINDS));
    if mods.is_err() && hs.is_err() {
        return None;
    }
    let mut out = Vec::new();
    for m in mods.unwrap_or_default() {
        if m.path.to_lowercase().contains(needle) {
            out.push(("DLL".to_string(), m.path, None));
        }
    }
    if let Ok(hs) = hs {
        for h in hs.list {
            if !h.name.is_empty() && h.name.to_lowercase().contains(needle) {
                out.push((h.kind, h.name, Some(h.value)));
            }
        }
    }
    Some(out)
}

/// Searches every process for `query`, a few at a time, telling `emit` as it goes.
/// Stops early when `alive` turns false (a newer search, or Stop).
#[cfg(windows)]
pub fn find(query: &str, alive: impl Fn() -> bool + Sync, emit: impl Fn(FindEvent) + Sync) {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    let needle = find_needle(query);
    let me = std::process::id();
    let procs: Vec<_> = crate::procs::Snapshotter::default()
        .take()
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.pid != 0 && p.pid != me)
        .collect();
    let total = procs.len();
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let skipped = AtomicUsize::new(0);
    let found = AtomicUsize::new(0);
    let full = AtomicBool::new(false);
    emit(FindEvent::Progress { done: 0, total });
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| loop {
                if !alive() || full.load(Ordering::Relaxed) {
                    break;
                }
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(p) = procs.get(i) else { break };
                match find_in(p.pid, &needle) {
                    None => {
                        skipped.fetch_add(1, Ordering::Relaxed);
                    }
                    Some(hits) if !hits.is_empty() => {
                        let started = crate::procs::filetime_to_unix_ms(p.create_time);
                        let room = MAX_HITS.saturating_sub(found.fetch_add(hits.len(), Ordering::Relaxed));
                        if room < hits.len() {
                            full.store(true, Ordering::Relaxed);
                        }
                        let hits = hits
                            .into_iter()
                            .take(room)
                            .map(|(kind, name, handle)| Hit { pid: p.pid, started, process: p.name.clone(), kind, name, handle })
                            .collect::<Vec<_>>();
                        if !hits.is_empty() && alive() {
                            emit(FindEvent::Hits { hits });
                        }
                    }
                    Some(_) => {}
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                if alive() {
                    emit(FindEvent::Progress { done: d, total });
                }
            });
        }
    });
    emit(FindEvent::Done {
        searched: done.load(Ordering::Relaxed) - skipped.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        truncated: full.load(Ordering::Relaxed),
        cancelled: !alive(),
    });
}

#[cfg(not(windows))]
pub fn find(_query: &str, _alive: impl Fn() -> bool + Sync, emit: impl Fn(FindEvent) + Sync) {
    emit(FindEvent::Done { searched: 0, skipped: 0, truncated: false, cancelled: false });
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

    /// A whole search, timed. `cargo test --release find_everywhere -- --ignored --nocapture`
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn find_everywhere() {
        for q in ["kernel32.dll", "onedrive", r"hklm\software\microsoft"] {
            let t = std::time::Instant::now();
            let hits = std::sync::Mutex::new(0usize);
            let last = std::sync::Mutex::new(None);
            find(q, || true, |e| match e {
                FindEvent::Hits { hits: h } => *hits.lock().unwrap() += h.len(),
                FindEvent::Done { .. } => *last.lock().unwrap() = Some(e),
                _ => {}
            });
            println!("{q}: {} hits in {} ms, {:?}", hits.lock().unwrap(), t.elapsed().as_millis(), last.lock().unwrap());
        }
    }

    #[test]
    fn search_text() {
        assert_eq!(find_needle("  \"C:\\Users\\Alex\\Report.DOCX\"  "), r"c:\users\alex\report.docx");
        assert_eq!(find_needle("'nvldumdx.dll'"), "nvldumdx.dll");
    }

    /// A child process holding a file open is found by the file's name, and so is a DLL it loads.
    #[cfg(windows)]
    #[test]
    fn finds_who_holds_a_file() {
        let path = std::env::temp_dir().join(format!("tasq-find-{}.txt", std::process::id()));
        std::fs::write(&path, "x").unwrap();
        // PowerShell opens the file and waits, so it holds a handle to it.
        let script = format!("$f=[IO.File]::OpenRead('{}'); Start-Sleep 20", path.display());
        let mut child = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).spawn().unwrap();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let mut hits = Vec::new();
        for _ in 0..40 {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if let Some(h) = find_in(child.id(), &find_needle(&name)) {
                if !h.is_empty() {
                    hits = h;
                    break;
                }
            }
        }
        let dll = find_in(child.id(), "kernel32.dll").unwrap_or_default();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&path);
        assert!(hits.iter().any(|(k, n, h)| k == "File" && n.to_lowercase().ends_with(&name.to_lowercase()) && h.is_some()), "{hits:?}");
        assert!(dll.iter().any(|(k, _, h)| k == "DLL" && h.is_none()));
    }

    /// Closing a file a child holds frees the file, and only the right handle is closed.
    #[cfg(windows)]
    #[test]
    fn closes_a_handle_a_child_holds() {
        let path = std::env::temp_dir().join(format!("tasq-close-{}.txt", std::process::id()));
        std::fs::write(&path, "x").unwrap();
        let script = format!("$f=[IO.File]::Open('{}','Open','Read','None'); Start-Sleep 20", path.display());
        let mut child = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).spawn().unwrap();
        let file = path.file_name().unwrap().to_string_lossy().to_lowercase();
        let mut held = None;
        for _ in 0..40 {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if let Ok(h) = handles_of(child.id(), Some(&["File"])) {
                if let Some(x) = h.list.into_iter().find(|x| x.name.to_lowercase().ends_with(&file)) {
                    held = Some(x);
                    break;
                }
            }
        }
        let pid = child.id();
        let result = (|| {
            let h = held.ok_or("the child never opened the file")?;
            // Shared with nobody: while it is held, the file can't be read or deleted.
            if std::fs::read(&path).is_ok() {
                return Err("the file was readable while held".to_string());
            }
            let wrong = close_handle(pid, 0, h.value, "File", r"C:\somewhere\else.txt");
            if wrong.as_ref().err().map(String::as_str) != Some(CHANGED) {
                return Err(format!("a different name was not refused: {wrong:?}"));
            }
            if close_handle(pid, 0, h.value, "Key", &h.name).is_ok() {
                return Err("a different type was not refused".into());
            }
            if close_handle(pid, 1, h.value, "File", &h.name).is_ok() {
                return Err("a wrong start time was not refused".into());
            }
            close_handle(pid, 0, h.value, "File", &h.name)?;
            std::fs::read(&path).map_err(|e| format!("still held after closing: {e}"))?;
            let again = close_handle(pid, 0, h.value, "File", &h.name);
            if again.as_ref().err().map(String::as_str) != Some(GONE) {
                return Err(format!("closing twice: {again:?}"));
            }
            Ok(())
        })();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&path);
        result.unwrap();
        assert_eq!(close_handle(4, 0, 4, "File", "x").unwrap_err(), WINDOWS_NEEDS);
        assert_eq!(close_handle(std::process::id(), 0, 4, "File", "x").unwrap_err(), NOT_OWN);
        assert_eq!(close_handle(pid, 0, 4, "File", "").unwrap_err(), NO_NAME);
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
