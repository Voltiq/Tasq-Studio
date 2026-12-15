//! The threads of one process, and what one of them is doing: its call stack.
//!
//! The list comes from the same snapshot as the process list, so it costs no
//! extra access. A thread's start function and the frames of its stack are
//! named from the export tables of the DLLs on disk, the way Process Explorer
//! names them without symbols: nothing is downloaded, and a function a DLL
//! doesn't export shows as an offset into the DLL.
//!
//! To read a stack, the thread is paused for the moment it takes to walk it
//! (well under a millisecond for most), then resumed whatever happens.

use serde::Serialize;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ThreadInfo {
    pub tid: u32,
    /// Milliseconds since 1970.
    pub started: u64,
    /// Kernel and user time together, in 100 ns units.
    pub cpu_time: u64,
    /// What it is doing, in words: Running, Waiting, Sleeping…
    pub state: String,
    /// Windows' own name for why it waits (WrQueue, UserRequest…); empty unless waiting.
    pub wait_reason: String,
    pub priority: i32,
    pub base_priority: i32,
    pub switches: u32,
    /// Where it started, as module!function+0x10; empty when it can't be read.
    pub start: String,
    /// The name the app gave the thread, if any.
    pub name: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Threads {
    pub list: Vec<ThreadInfo>,
    /// False when Windows let us list the threads but not see where they start.
    pub named: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub address: u64,
    /// module!function+0x10, module+0x1234, or the bare address.
    pub text: String,
}

const ENDED: &str = "The process has already ended.";
const THREAD_ENDED: &str = "The thread has already ended.";
const NEED_ADMIN: &str = "Restart Tasq Studio as administrator to look inside this process.";
const PROTECTED: &str = "Windows protects this process: no app can look inside it.";
const KERNEL: &str = "This thread runs in the Windows kernel; apps can't read its stack.";
const OWN: &str = "Tasq Studio doesn't pause its own threads to read their stacks.";

/// The most frames read from one stack.
const MAX_FRAMES: usize = 128;

/// What a thread is doing, from its state and wait reason, in words.
pub fn state_text(state: u32, reason: u32) -> &'static str {
    match state {
        0 => "Starting",
        1 | 3 | 7 => "Ready",
        2 => "Running",
        4 => "Ending",
        6 => "Waiting for memory",
        _ => match reason {
            5 | 12 => "Suspended",
            4 | 11 => "Sleeping",
            15 => "Waiting for work",
            16 | 17 => "Waiting for another process",
            21 | 27 | 28 | 29 | 34 | 35 => "Waiting for a lock",
            _ => "Waiting",
        },
    }
}

/// Windows' name for a wait reason (KWAIT_REASON).
pub fn wait_reason_name(reason: u32) -> &'static str {
    const NAMES: [&str; 43] = [
        "Executive", "FreePage", "PageIn", "PoolAllocation", "DelayExecution", "Suspended", "UserRequest", "WrExecutive",
        "WrFreePage", "WrPageIn", "WrPoolAllocation", "WrDelayExecution", "WrSuspended", "WrUserRequest", "WrEventPair",
        "WrQueue", "WrLpcReceive", "WrLpcReply", "WrVirtualMemory", "WrPageOut", "WrRendezvous", "WrKeyedEvent",
        "WrTerminated", "WrProcessInSwap", "WrCpuRateControl", "WrCalloutStack", "WrKernel", "WrResource", "WrPushLock",
        "WrMutex", "WrQuantumEnd", "WrDispatchInt", "WrPreempted", "WrYieldExecution", "WrFastMutex", "WrGuardedMutex",
        "WrRundown", "WrAlertByThreadId", "WrDeferredPreempt", "WrPhysicalFault", "WrIoRing", "WrMdlCache", "WrRcu",
    ];
    NAMES.get(reason as usize).copied().unwrap_or("")
}

/// What a program file on disk says about its code: exported names, and where
/// each function begins and ends (x64 files list every function for unwinding).
#[derive(Default, Debug)]
pub struct Image {
    /// (RVA, name), sorted by RVA.
    pub exports: Vec<(u32, String)>,
    /// (begin, end) RVAs, sorted; empty for 32-bit files, which don't list them.
    pub functions: Vec<(u32, u32)>,
}

impl Image {
    pub fn read(path: &str) -> Option<Image> {
        use std::os::windows::fs::FileExt;
        let f = std::fs::File::open(path).ok()?;
        let u16_at = |b: &[u8], o: usize| b.get(o..o + 2).map(|s| u16::from_le_bytes([s[0], s[1]]));
        let u32_at = |b: &[u8], o: usize| b.get(o..o + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]));
        let mut head = vec![0u8; 4096];
        let n = f.seek_read(&mut head, 0).ok()?;
        head.truncate(n);
        let pe = u32_at(&head, 0x3c)? as usize;
        if u32_at(&head, pe)? != 0x4550 {
            return None;
        }
        let opt = pe + 24;
        let table = opt + u16_at(&head, pe + 20)? as usize;
        let dirs = match u16_at(&head, opt)? {
            0x10b => opt + 96,
            0x20b => opt + 112,
            _ => return None,
        };
        // (virtual address, size in memory, file offset, size in file) of each section.
        let sections: Vec<(u32, u32, u32, u32)> = (0..u16_at(&head, pe + 6)? as usize)
            .filter_map(|i| {
                let s = table + i * 40;
                Some((u32_at(&head, s + 12)?, u32_at(&head, s + 8)?, u32_at(&head, s + 20)?, u32_at(&head, s + 16)?))
            })
            .collect();
        // The whole section holding `rva`, with the RVA it starts at.
        let section = |rva: u32| -> Option<(u32, Vec<u8>)> {
            let &(va, _, raw_at, raw_size) = sections.iter().find(|(va, vs, _, rs)| rva >= *va && rva - va < (*vs).max(*rs))?;
            if raw_size > 64 << 20 {
                return None;
            }
            let mut data = vec![0u8; raw_size as usize];
            let n = f.seek_read(&mut data, raw_at as u64).ok()?;
            data.truncate(n);
            Some((va, data))
        };
        let mut image = Image::default();

        let (dir_rva, dir_size) = (u32_at(&head, dirs)?, u32_at(&head, dirs + 4)?);
        if dir_rva != 0 && dir_size >= 40 {
            if let Some((va, data)) = section(dir_rva) {
                let at = |rva: u32| rva.checked_sub(va).map(|o| o as usize);
                let d = at(dir_rva)?;
                let count = u32_at(&data, d + 20)? as usize;
                let names = u32_at(&data, d + 24)? as usize;
                let funcs = at(u32_at(&data, d + 28)?)?;
                let name_ptrs = at(u32_at(&data, d + 32)?)?;
                let ordinals = at(u32_at(&data, d + 36)?)?;
                for i in 0..names.min(100_000) {
                    let Some(ord) = u16_at(&data, ordinals + i * 2) else { break };
                    if ord as usize >= count {
                        continue;
                    }
                    let Some(rva) = u32_at(&data, funcs + ord as usize * 4) else { continue };
                    // Zero, or an RVA inside the directory: forwarded to another DLL, not code here.
                    if rva == 0 || (rva >= dir_rva && rva - dir_rva < dir_size) {
                        continue;
                    }
                    let Some(name) = u32_at(&data, name_ptrs + i * 4).and_then(at).and_then(|o| data.get(o..)) else { continue };
                    let end = name.iter().take(512).position(|&b| b == 0).unwrap_or(0);
                    if end > 0 {
                        image.exports.push((rva, String::from_utf8_lossy(&name[..end]).into_owned()));
                    }
                }
                image.exports.sort_unstable_by_key(|e| e.0);
                image.exports.dedup_by_key(|e| e.0);
            }
        }

        // The exception directory of an x64 file: one 12-byte entry per function (begin, end, unwind info).
        let (pdata_rva, pdata_size) = (u32_at(&head, dirs + 24)?, u32_at(&head, dirs + 28)?);
        if u16_at(&head, opt)? == 0x20b && pdata_rva != 0 {
            if let Some((va, data)) = section(pdata_rva) {
                let start = (pdata_rva - va) as usize;
                let end = (start + pdata_size as usize).min(data.len());
                image.functions = data.get(start..end).unwrap_or_default().chunks_exact(12).filter_map(|e| Some((u32_at(e, 0)?, u32_at(e, 4)?))).collect();
                image.functions.sort_unstable();
            }
        }
        Some(image)
    }

    /// The exported function `rva` is in, with how far into it. Inside a function the
    /// file lists, only when that function begins at an export. Elsewhere (small functions
    /// that need no unwinding aren't listed, nor anything in 32-bit files), the export just
    /// before, if it is near and no listed function lies in between.
    pub fn function_at(&self, rva: u32) -> Option<(&str, u32)> {
        let named = |begin: u32| {
            let i = self.exports.binary_search_by_key(&begin, |e| e.0).ok()?;
            Some((self.exports[i].1.as_str(), rva - begin))
        };
        let mut floor = 0;
        if let Some(i) = self.functions.partition_point(|f| f.0 <= rva).checked_sub(1) {
            let (begin, end) = self.functions[i];
            if rva < end {
                return named(begin);
            }
            floor = end;
        }
        let i = self.exports.partition_point(|e| e.0 <= rva).checked_sub(1)?;
        let begin = self.exports[i].0;
        (begin >= floor && rva - begin < 0x1000).then(|| named(begin)).flatten()
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::nt::{SYSTEM_PROCESS_INFORMATION, SYSTEM_THREAD_INFORMATION};
    use crate::procs::{filetime_to_unix_ms, open, Handle, Snapshotter};
    use parking_lot::Mutex;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::{Arc, OnceLock};
    use std::time::SystemTime;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, LocalFree, HANDLE};
    use windows_sys::Win32::System::Threading::{
        GetProcessIdOfThread, GetThreadDescription, OpenThread, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ,
        THREAD_QUERY_INFORMATION, THREAD_QUERY_LIMITED_INFORMATION,
    };

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationThread(thread: HANDLE, class: u32, info: *mut c_void, len: u32, ret_len: *mut u32) -> i32;
    }
    const THREAD_QUERY_SET_WIN32_START_ADDRESS: u32 = 9;

    /// A module loaded in the process, for naming addresses.
    #[derive(Clone)]
    struct Module {
        base: u64,
        size: u64,
        name: String,
        path: String,
    }

    /// The process's modules, by address; None when Windows won't list them.
    fn modules(pid: u32) -> Option<Vec<Module>> {
        let mut list: Vec<Module> = crate::inspect::modules_of(pid, false)
            .ok()?
            .into_iter()
            .map(|m| Module { base: m.base, size: m.size, name: m.name, path: m.path })
            .collect();
        list.sort_by_key(|m| m.base);
        Some(list)
    }

    /// Program files by path, good while the file's size and time stay the same.
    fn image(path: &str) -> Arc<Image> {
        static CACHE: OnceLock<Mutex<HashMap<String, (SystemTime, u64, Arc<Image>)>>> = OnceLock::new();
        let cache = CACHE.get_or_init(Default::default);
        let stamp = std::fs::metadata(path).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
        let key = path.to_lowercase();
        if let (Some(stamp), Some((t, s, e))) = (stamp, cache.lock().get(&key)) {
            if stamp == (*t, *s) {
                return e.clone();
            }
        }
        let e = Arc::new(Image::read(path).unwrap_or_default());
        if let Some((t, s)) = stamp {
            cache.lock().insert(key, (t, s, e.clone()));
        }
        e
    }

    /// An address as people read it: module!function+0x10, module+0x1234, or 0x7FF6….
    /// `inside` names the function a return address was called from, one byte earlier.
    fn name_address(modules: &[Module], address: u64, inside: bool) -> String {
        let at = modules.partition_point(|m| m.base <= address);
        let Some(m) = at.checked_sub(1).map(|i| &modules[i]).filter(|m| address - m.base < m.size) else {
            return format!("0x{address:X}");
        };
        let rva = (address - m.base) as u32;
        let image = image(&m.path);
        let look = rva.saturating_sub(inside as u32);
        match image.function_at(look) {
            Some((name, off)) => {
                let off = off + (rva - look);
                let name = undecorate(name);
                if off == 0 {
                    format!("{}!{name}", m.name)
                } else {
                    format!("{}!{name}+0x{off:X}", m.name)
                }
            }
            None => format!("{}+0x{rva:X}", m.name),
        }
    }

    /// A C++ export's readable name (?Run@Worker@@QEAAXXZ → Worker::Run).
    fn undecorate(name: &str) -> String {
        if !name.starts_with('?') {
            return name.to_string();
        }
        use windows_sys::Win32::System::Diagnostics::Debug::UnDecorateSymbolNameW;
        const UNDNAME_NAME_ONLY: u32 = 0x1000;
        let w = crate::procs::wide(name);
        let mut buf = [0u16; 512];
        let _lock = dbghelp().lock();
        let n = unsafe { UnDecorateSymbolNameW(w.as_ptr(), buf.as_mut_ptr(), buf.len() as u32, UNDNAME_NAME_ONLY) } as usize;
        if n == 0 {
            name.to_string()
        } else {
            String::from_utf16_lossy(&buf[..n])
        }
    }

    /// DbgHelp may be used by one thread at a time.
    fn dbghelp() -> &'static Mutex<()> {
        static L: OnceLock<Mutex<()>> = OnceLock::new();
        L.get_or_init(Default::default)
    }

    struct ThreadHandle(HANDLE);
    impl Drop for ThreadHandle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn open_thread(tid: u32, access: u32) -> Option<ThreadHandle> {
        let h = unsafe { OpenThread(access, 0, tid) };
        (!h.is_null()).then_some(ThreadHandle(h))
    }

    fn denied() -> String {
        if crate::system::is_elevated() { PROTECTED.into() } else { NEED_ADMIN.into() }
    }

    /// Where a thread started, as the app sees it (its Win32 start address).
    fn start_address(t: &ThreadHandle) -> Option<u64> {
        let mut a = 0usize;
        let ok = unsafe {
            NtQueryInformationThread(t.0, THREAD_QUERY_SET_WIN32_START_ADDRESS, &mut a as *mut _ as *mut c_void, size_of::<usize>() as u32, std::ptr::null_mut())
        } >= 0;
        (ok && a != 0).then_some(a as u64)
    }

    fn description(t: &ThreadHandle) -> String {
        let mut p: windows_sys::core::PWSTR = std::ptr::null_mut();
        if unsafe { GetThreadDescription(t.0, &mut p) } < 0 || p.is_null() {
            return String::new();
        }
        let s = unsafe {
            let n = (0..).take_while(|&i| *p.add(i) != 0).count();
            String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
        };
        unsafe { LocalFree(p as _) };
        s
    }

    fn snapshotter() -> &'static Mutex<Snapshotter> {
        static S: OnceLock<Mutex<Snapshotter>> = OnceLock::new();
        S.get_or_init(Default::default)
    }

    pub fn threads(pid: u32) -> Result<Threads, String> {
        let mut raw = Vec::new();
        {
            let mut snap = snapshotter().lock();
            let bytes = snap.bytes()?;
            let head = size_of::<SYSTEM_PROCESS_INFORMATION>();
            let size = size_of::<SYSTEM_THREAD_INFORMATION>();
            let mut offset = 0usize;
            let mut found = false;
            while offset + head <= bytes.len() {
                let p = unsafe { std::ptr::read_unaligned(bytes.as_ptr().add(offset) as *const SYSTEM_PROCESS_INFORMATION) };
                if p.UniqueProcessId as u32 == pid {
                    found = true;
                    for i in 0..p.NumberOfThreads as usize {
                        let at = offset + head + i * size;
                        if at + size > bytes.len() {
                            break;
                        }
                        raw.push(unsafe { std::ptr::read_unaligned(bytes.as_ptr().add(at) as *const SYSTEM_THREAD_INFORMATION) });
                    }
                    break;
                }
                if p.NextEntryOffset == 0 {
                    break;
                }
                offset += p.NextEntryOffset as usize;
            }
            if !found {
                return Err(ENDED.into());
            }
        }
        let kernel = pid == 0 || pid == 4;
        let mods = if kernel { None } else { modules(pid) };
        let mut named = false;
        let list = raw
            .iter()
            .map(|t| {
                let tid = t.ClientId.UniqueThread as u32;
                let waiting = matches!(t.ThreadState, 5 | 9);
                let mut info = ThreadInfo {
                    tid,
                    started: filetime_to_unix_ms(t.CreateTime),
                    cpu_time: (t.KernelTime + t.UserTime).max(0) as u64,
                    state: state_text(t.ThreadState, t.WaitReason).into(),
                    wait_reason: if waiting { wait_reason_name(t.WaitReason).into() } else { String::new() },
                    priority: t.Priority,
                    base_priority: t.BasePriority,
                    switches: t.ContextSwitches,
                    start: String::new(),
                    name: String::new(),
                };
                if !kernel {
                    if let Some(h) = open_thread(tid, THREAD_QUERY_INFORMATION) {
                        if let (Some(a), Some(m)) = (start_address(&h), &mods) {
                            info.start = name_address(m, a, false);
                            named = true;
                        }
                        info.name = description(&h);
                    } else if let Some(h) = open_thread(tid, THREAD_QUERY_LIMITED_INFORMATION) {
                        info.name = description(&h);
                    }
                }
                info
            })
            .collect();
        Ok(Threads { list, named })
    }

    #[cfg(target_arch = "x86_64")]
    pub fn stack(pid: u32, tid: u32) -> Result<Vec<Frame>, String> {
        use windows_sys::Win32::System::Diagnostics::Debug::*;
        use windows_sys::Win32::System::SystemInformation::{IMAGE_FILE_MACHINE_AMD64, IMAGE_FILE_MACHINE_I386};
        use windows_sys::Win32::System::Threading::{IsWow64Process, ResumeThread, SuspendThread, THREAD_GET_CONTEXT, THREAD_SUSPEND_RESUME};

        /// GetThreadContext needs a 16-byte aligned CONTEXT.
        #[repr(C, align(16))]
        struct Aligned(CONTEXT);

        /// Resumes the thread when dropped, however the walk ends.
        struct Paused(HANDLE);
        impl Drop for Paused {
            fn drop(&mut self) {
                unsafe { ResumeThread(self.0) };
            }
        }

        /// Ends the DbgHelp session for the process when dropped.
        struct Session(HANDLE);
        impl Drop for Session {
            fn drop(&mut self) {
                unsafe { SymCleanup(self.0) };
            }
        }

        if pid == 0 || pid == 4 {
            return Err(KERNEL.into());
        }
        if pid == std::process::id() {
            return Err(OWN.into());
        }
        let process: Handle = open(pid, PROCESS_QUERY_INFORMATION | PROCESS_VM_READ).ok_or_else(|| match unsafe { GetLastError() } {
            87 => ENDED.to_string(),
            _ => denied(),
        })?;
        let thread = open_thread(tid, THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION).ok_or_else(|| match unsafe {
            GetLastError()
        } {
            87 => THREAD_ENDED.to_string(),
            _ => denied(),
        })?;
        if unsafe { GetProcessIdOfThread(thread.0) } != pid {
            return Err(THREAD_ENDED.into());
        }
        let mut wow = 0;
        unsafe { IsWow64Process(process.0, &mut wow) };
        let modules = modules(pid).unwrap_or_default();

        let mut pcs = Vec::new();
        {
            let _lock = dbghelp().lock();
            unsafe {
                SymSetOptions(SYMOPT_DEFERRED_LOADS | SYMOPT_FAIL_CRITICAL_ERRORS | SYMOPT_NO_PROMPTS | SYMOPT_INCLUDE_32BIT_MODULES);
                // An empty search path: DbgHelp never looks for symbol files. Not asked to find the
                // modules itself either: its own scan fails while the process is still loading some.
                let empty = [0u16];
                if SymInitializeW(process.0, empty.as_ptr(), 0) == 0 {
                    return Err(std::io::Error::last_os_error().to_string());
                }
            }
            let _session = Session(process.0);
            // The unwind tables come from these.
            for m in &modules {
                let path = crate::procs::wide(&m.path);
                unsafe { SymLoadModuleExW(process.0, std::ptr::null_mut(), path.as_ptr(), std::ptr::null(), m.base, m.size as u32, std::ptr::null(), 0) };
            }
            let mut frame: STACKFRAME64 = unsafe { std::mem::zeroed() };
            frame.AddrPC.Mode = AddrModeFlat;
            frame.AddrFrame.Mode = AddrModeFlat;
            frame.AddrStack.Mode = AddrModeFlat;
            let mut x64: Aligned = unsafe { std::mem::zeroed() };
            let mut x86: WOW64_CONTEXT = unsafe { std::mem::zeroed() };
            if unsafe { SuspendThread(thread.0) } == u32::MAX {
                return Err(THREAD_ENDED.into());
            }
            let _paused = Paused(thread.0);
            let (machine, context) = if wow != 0 {
                x86.ContextFlags = WOW64_CONTEXT_FULL;
                if unsafe { Wow64GetThreadContext(thread.0, &mut x86) } == 0 {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                frame.AddrPC.Offset = x86.Eip as u64;
                frame.AddrFrame.Offset = x86.Ebp as u64;
                frame.AddrStack.Offset = x86.Esp as u64;
                (IMAGE_FILE_MACHINE_I386, &mut x86 as *mut _ as *mut c_void)
            } else {
                x64.0.ContextFlags = CONTEXT_FULL_AMD64;
                if unsafe { GetThreadContext(thread.0, &mut x64.0) } == 0 {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                frame.AddrPC.Offset = x64.0.Rip;
                frame.AddrFrame.Offset = x64.0.Rbp;
                frame.AddrStack.Offset = x64.0.Rsp;
                (IMAGE_FILE_MACHINE_AMD64, &mut x64.0 as *mut _ as *mut c_void)
            };
            while pcs.len() < MAX_FRAMES {
                let ok = unsafe {
                    StackWalk64(
                        machine as u32,
                        process.0,
                        thread.0,
                        &mut frame,
                        context,
                        None,
                        Some(SymFunctionTableAccess64),
                        Some(SymGetModuleBase64),
                        None,
                    )
                };
                let (pc, sp) = (frame.AddrPC.Offset, frame.AddrStack.Offset);
                // Code generated at run time (.NET, JavaScript) has no unwind tables, and a walk
                // through it can go astray: stop at an address that can't be code (too low, or on
                // the stack itself), or when the stack stops growing.
                let astray = pc < 0x10000 || pc.abs_diff(sp) < 1 << 20 || pcs.last().is_some_and(|&(_, last)| sp <= last);
                if ok == 0 || astray {
                    break;
                }
                pcs.push((pc, sp));
            }
        }
        Ok(pcs.iter().enumerate().map(|(i, &(pc, _))| Frame { address: pc, text: name_address(&modules, pc, i > 0) }).collect())
    }

    #[cfg(not(target_arch = "x86_64"))]
    pub fn stack(_pid: u32, _tid: u32) -> Result<Vec<Frame>, String> {
        Err("Stacks are read only by the x64 build of Tasq Studio.".into())
    }
}

#[cfg(windows)]
pub use win::{stack, threads};

#[cfg(not(windows))]
pub fn threads(_pid: u32) -> Result<Threads, String> {
    Err(NEED_ADMIN.into())
}

#[cfg(not(windows))]
pub fn stack(_pid: u32, _tid: u32) -> Result<Vec<Frame>, String> {
    Err(NEED_ADMIN.into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn system32(name: &str) -> String {
        format!(r"{}\System32\{name}", std::env::var("SystemRoot").unwrap())
    }

    #[test]
    fn reads_program_files() {
        let k = Image::read(&system32("kernel32.dll")).unwrap();
        assert!(k.exports.len() > 1000 && k.functions.len() > 1000, "{} {}", k.exports.len(), k.functions.len());
        assert!(k.exports.windows(2).all(|w| w[0].0 < w[1].0));
        let (rva, _) = k.exports.iter().find(|e| e.1 == "CreateFileW").expect("CreateFileW is exported");
        assert_eq!(k.function_at(*rva), Some(("CreateFileW", 0)));
        assert_eq!(k.function_at(rva + 2), Some(("CreateFileW", 2)));
        assert_eq!(k.function_at(0), None);
        // A function nobody exports is not named after the export before it.
        let hidden = k.functions.iter().find(|f| k.exports.binary_search_by_key(&f.0, |e| e.0).is_err()).unwrap();
        assert_eq!(k.function_at(hidden.0 + 1), None);
        // A file with no exports, and one that isn't a program.
        assert!(Image::read(&std::env::current_exe().unwrap().to_string_lossy()).unwrap().exports.is_empty());
        assert!(Image::read(&system32("drivers\\etc\\hosts")).is_none());
        // A 32-bit file: no function list, so only a near export names an address.
        let wow = format!(r"{}\SysWOW64\kernel32.dll", std::env::var("SystemRoot").unwrap());
        if let Some(w) = Image::read(&wow) {
            assert!(w.functions.is_empty() && w.exports.len() > 1000);
            let (rva, _) = w.exports.iter().find(|e| e.1 == "CreateFileW").unwrap();
            assert_eq!(w.function_at(rva + 3), Some(("CreateFileW", 3)));
        }
    }

    #[test]
    fn states_in_words() {
        assert_eq!(state_text(2, 0), "Running");
        assert_eq!(state_text(5, 15), "Waiting for work");
        assert_eq!(state_text(5, 5), "Suspended");
        assert_eq!(state_text(5, 37), "Waiting");
        assert_eq!(wait_reason_name(15), "WrQueue");
        assert_eq!(wait_reason_name(99), "");
    }

    /// A child's threads are listed with their start functions, and the stack of
    /// one shows where it waits; the child keeps running after being paused.
    #[test]
    fn lists_threads_and_reads_a_stack() {
        let mut child = std::process::Command::new("powershell").args(["-NoProfile", "-Command", "Start-Sleep 30"]).spawn().unwrap();
        let pid = child.id();
        let result = (|| {
            let mut list = None;
            for _ in 0..40 {
                std::thread::sleep(std::time::Duration::from_millis(250));
                if let Ok(t) = threads(pid) {
                    if t.list.len() > 3 && t.list.iter().all(|t| !t.start.is_empty()) {
                        list = Some(t);
                        break;
                    }
                }
            }
            let t = list.ok_or("the child's threads never showed start functions")?;
            if !t.named {
                return Err("start addresses not read".to_string());
            }
            let mut stacks = Vec::new();
            for th in &t.list {
                let frames = stack(pid, th.tid)?;
                stacks.push(frames.iter().map(|f| f.text.clone()).collect::<Vec<_>>());
            }
            // A thread pool worker waits in ntdll, and every thread began in ntdll's RtlUserThreadStart.
            let Some(text) = stacks.iter().find(|s| {
                s.len() >= 3 && s[0].starts_with("ntdll.dll!") && s.last().is_some_and(|f| f.starts_with("ntdll.dll!RtlUserThreadStart"))
            }) else {
                return Err(format!("no complete stack: {stacks:#?}"));
            };
            // No stack runs off into values that can't be code.
            if let Some(bad) = stacks.iter().flatten().find(|f| f.starts_with("0x") && f.len() < 8) {
                return Err(format!("a stray frame: {bad}"));
            }
            if stack(pid, 1).is_ok() {
                return Err("a thread of another process was read".into());
            }
            Ok(text.join("\n"))
        })();
        let alive = child.try_wait().unwrap().is_none();
        let _ = child.kill();
        let _ = child.wait();
        println!("{}", result.as_ref().unwrap_or(&String::new()));
        result.unwrap();
        assert!(alive, "the child must still run after its threads were paused");
        assert_eq!(stack(std::process::id(), 1).unwrap_err(), OWN);
        assert_eq!(stack(4, 8).unwrap_err(), KERNEL);
        let own = threads(std::process::id()).unwrap();
        assert!(own.list.len() >= 2 && own.named);
    }
}

/// The thread list of every process, timed. `cargo test --release threads_survey -- --ignored --nocapture`
#[cfg(all(test, windows))]
#[test]
#[ignore]
fn threads_survey() {
    let procs = crate::procs::Snapshotter::default().take().unwrap();
    let (mut ok, mut err, mut threads_seen, mut started_named) = (0, 0, 0, 0);
    let mut slowest = (0u128, String::new(), 0usize);
    let all = std::time::Instant::now();
    for p in &procs {
        let t = std::time::Instant::now();
        match threads(p.pid) {
            Ok(list) => {
                ok += 1;
                threads_seen += list.list.len();
                started_named += list.list.iter().filter(|t| t.start.contains('!')).count();
                let ms = t.elapsed().as_millis();
                if ms > slowest.0 {
                    slowest = (ms, p.name.clone(), list.list.len());
                }
            }
            Err(_) => err += 1,
        }
    }
    println!(
        "{ok} listed, {err} refused, {threads_seen} threads ({started_named} start functions named) in {} ms; slowest {} ms: {} ({} threads)",
        all.elapsed().as_millis(),
        slowest.0,
        slowest.1,
        slowest.2
    );
}

/// Stacks of a process busy on the CPU, read over and over: it must keep running, and
/// the busy thread's stack must be read while it runs. `cargo test --release busy_stacks -- --ignored --nocapture`
#[cfg(all(test, windows))]
#[test]
#[ignore]
fn busy_stacks() {
    let mut child = std::process::Command::new("powershell").args(["-NoProfile", "-Command", "$i=0; while ($true) { $i++ }"]).spawn().unwrap();
    let pid = child.id();
    std::thread::sleep(std::time::Duration::from_secs(2));
    let (mut reads, mut frames, mut worst) = (0, 0, std::time::Duration::ZERO);
    for _ in 0..20 {
        for th in threads(pid).unwrap().list {
            let t = std::time::Instant::now();
            if let Ok(f) = stack(pid, th.tid) {
                reads += 1;
                frames += f.len();
            }
            worst = worst.max(t.elapsed());
        }
    }
    let busy = threads(pid).unwrap().list.iter().filter(|t| t.state == "Running" || t.state == "Ready").count();
    let alive = child.try_wait().unwrap().is_none();
    let _ = child.kill();
    let _ = child.wait();
    println!("{reads} stacks, {frames} frames, slowest {} ms, {busy} thread(s) running at the end", worst.as_millis());
    assert!(alive && reads > 100);
}
