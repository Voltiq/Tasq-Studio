//! What can be done to a process: end it (or its whole tree), suspend and
//! resume it, change its priority, affinity or efficiency mode; and starting
//! new ones.
//!
//! Every action names the process by PID *and* start time, and checks both
//! before touching anything, so a PID Windows reused for another process
//! between the click and the call is never hit.

use crate::procs::{filetime_to_unix_ms, RawProc};
use std::collections::{HashMap, HashSet};

#[cfg(windows)]
use crate::procs::{open, wide, Handle};

#[cfg(windows)]
fn last_error() -> String {
    std::io::Error::last_os_error().to_string()
}

/// Opens `pid` for `access`, after checking it's still the process that started at `started` (ms).
#[cfg(windows)]
pub(crate) fn open_checked(pid: u32, started: u64, access: u32) -> Result<Handle, String> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION};
    let h = open(pid, access | PROCESS_QUERY_LIMITED_INFORMATION).ok_or_else(|| {
        let e = std::io::Error::last_os_error();
        if e.raw_os_error() == Some(5) {
            "Access denied: Windows protects this process. Restarting Tasq Studio as administrator may help.".to_string()
        } else if e.raw_os_error() == Some(87) {
            "The process has already ended.".to_string()
        } else {
            e.to_string()
        }
    })?;
    let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let (mut c, mut x, mut k, mut u) = (zero, zero, zero, zero);
    if unsafe { GetProcessTimes(h.0, &mut c, &mut x, &mut k, &mut u) } != 0 {
        let created = ((c.dwHighDateTime as i64) << 32) | c.dwLowDateTime as i64;
        // Start times are sent in whole milliseconds.
        if started != 0 && filetime_to_unix_ms(created).abs_diff(started) > 1 {
            return Err("The process has already ended.".into());
        }
    }
    Ok(h)
}

#[cfg(windows)]
pub fn end(pid: u32, started: u64) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::{TerminateProcess, PROCESS_TERMINATE};
    if pid == std::process::id() {
        return Err("Tasq Studio doesn't end itself; close its window instead.".into());
    }
    let h = open_checked(pid, started, PROCESS_TERMINATE)?;
    if unsafe { TerminateProcess(h.0, 1) } == 0 {
        return Err(last_error());
    }
    Ok(())
}

/// The process and everything it started, children first, as (pid, started ms).
/// A child counts only if it started after its parent: the parent PID of an
/// orphan may since belong to an unrelated process.
pub fn tree(procs: &[RawProc], pid: u32) -> Vec<(u32, u64)> {
    let by_pid: HashMap<u32, &RawProc> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut children: HashMap<u32, Vec<&RawProc>> = HashMap::new();
    for p in procs {
        if p.pid == p.ppid || p.pid == 0 {
            continue;
        }
        if let Some(parent) = by_pid.get(&p.ppid) {
            if parent.create_time <= p.create_time {
                children.entry(p.ppid).or_default().push(p);
            }
        }
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    fn walk(pid: u32, children: &HashMap<u32, Vec<&RawProc>>, seen: &mut HashSet<u32>, out: &mut Vec<(u32, u64)>, by_pid: &HashMap<u32, &RawProc>) {
        if !seen.insert(pid) {
            return;
        }
        if let Some(kids) = children.get(&pid) {
            for k in kids {
                walk(k.pid, children, seen, out, by_pid);
            }
        }
        if let Some(p) = by_pid.get(&pid) {
            out.push((pid, filetime_to_unix_ms(p.create_time)));
        }
    }
    walk(pid, &children, &mut seen, &mut out, &by_pid);
    out
}

/// Ends a tree, leaves first. Returns how many ended and the first error, if any.
#[cfg(windows)]
pub fn end_tree(procs: &[RawProc], pid: u32, started: u64) -> (usize, Option<String>) {
    let mut ended = 0;
    let mut error = None;
    let list = tree(procs, pid);
    // The root must still be the process asked for.
    if list.last().is_some_and(|(p, s)| *p == pid && started != 0 && s.abs_diff(started) > 1) {
        return (0, Some("The process has already ended.".into()));
    }
    for (p, s) in list {
        if p == std::process::id() {
            continue;
        }
        match end(p, s) {
            Ok(()) => ended += 1,
            Err(e) if e.contains("already ended") => {}
            Err(e) => {
                error.get_or_insert(e);
            }
        }
    }
    (ended, error)
}

#[cfg(windows)]
pub fn suspend(pid: u32, started: u64, resume: bool) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::PROCESS_SUSPEND_RESUME;
    let h = open_checked(pid, started, PROCESS_SUSPEND_RESUME)?;
    let status = unsafe {
        if resume {
            crate::nt::NtResumeProcess(h.0 as isize)
        } else {
            crate::nt::NtSuspendProcess(h.0 as isize)
        }
    };
    if status < 0 {
        let code = unsafe { crate::nt::RtlNtStatusToDosError(status) };
        return Err(std::io::Error::from_raw_os_error(code as i32).to_string());
    }
    Ok(())
}

/// Priority classes by name, as Task Manager lists them.
pub fn priority_class(name: &str) -> Option<u32> {
    Some(match name {
        "realtime" => 0x100,
        "high" => 0x80,
        "aboveNormal" => 0x8000,
        "normal" => 0x20,
        "belowNormal" => 0x4000,
        "idle" => 0x40,
        _ => return None,
    })
}

#[cfg(windows)]
pub fn set_priority(pid: u32, started: u64, class: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::{SetPriorityClass, PROCESS_SET_INFORMATION};
    let c = priority_class(class).ok_or("Unknown priority")?;
    let h = open_checked(pid, started, PROCESS_SET_INFORMATION)?;
    if unsafe { SetPriorityClass(h.0, c) } == 0 {
        return Err(last_error());
    }
    Ok(())
}

/// The process's affinity and the system's, as bit masks of logical processors (first 64).
#[cfg(windows)]
pub fn affinity(pid: u32, started: u64) -> Result<(u64, u64), String> {
    use windows_sys::Win32::System::Threading::GetProcessAffinityMask;
    let h = open_checked(pid, started, 0)?;
    let (mut p, mut s) = (0usize, 0usize);
    if unsafe { GetProcessAffinityMask(h.0, &mut p, &mut s) } == 0 {
        return Err(last_error());
    }
    Ok((p as u64, s as u64))
}

#[cfg(windows)]
pub fn set_affinity(pid: u32, started: u64, mask: u64) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::{SetProcessAffinityMask, PROCESS_SET_INFORMATION};
    if mask == 0 {
        return Err("Choose at least one processor.".into());
    }
    let h = open_checked(pid, started, PROCESS_SET_INFORMATION)?;
    if unsafe { SetProcessAffinityMask(h.0, mask as usize) } == 0 {
        return Err(last_error());
    }
    Ok(())
}

/// Efficiency mode, as Task Manager does it: EcoQoS (power throttling) plus idle priority; off restores normal.
#[cfg(windows)]
pub fn set_efficiency(pid: u32, started: u64, on: bool) -> Result<(), String> {
    use windows_sys::Win32::System::Threading::{
        ProcessPowerThrottling, SetPriorityClass, SetProcessInformation, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        PROCESS_POWER_THROTTLING_STATE, PROCESS_SET_INFORMATION,
    };
    let h = open_checked(pid, started, PROCESS_SET_INFORMATION)?;
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: 1,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: if on { PROCESS_POWER_THROTTLING_EXECUTION_SPEED } else { 0 },
    };
    let ok = unsafe {
        SetProcessInformation(h.0, ProcessPowerThrottling, &state as *const _ as *const _, std::mem::size_of_val(&state) as u32)
    };
    if ok == 0 {
        return Err(last_error());
    }
    unsafe { SetPriorityClass(h.0, if on { 0x40 } else { 0x20 }) };
    Ok(())
}

/// Runs a program, document or command the way the Run box does; `admin` asks for elevation.
#[cfg(windows)]
pub fn run(command: &str, admin: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let command = command.trim();
    if command.is_empty() {
        return Err("Type the name of a program, folder, document or website.".into());
    }
    let (file, args) = split_command(command);
    let file_w = wide(&file);
    let args_w = wide(&args);
    let verb = wide(if admin { "runas" } else { "open" });
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOASYNC;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file_w.as_ptr();
    info.lpParameters = if args.is_empty() { std::ptr::null() } else { args_w.as_ptr() };
    info.nShow = SW_SHOWNORMAL;
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let e = std::io::Error::last_os_error();
        return Err(match e.raw_os_error() {
            Some(2) | Some(3) => format!("Windows can't find “{file}”."),
            Some(1223) => "Cancelled.".into(),
            _ => e.to_string(),
        });
    }
    Ok(())
}

/// Splits a Run-box line into the program and its arguments: a quoted first part, or up to the first space
/// unless the whole line names something that exists (a path with spaces).
pub fn split_command(line: &str) -> (String, String) {
    let line = line.trim();
    if let Some(rest) = line.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return (rest[..end].to_string(), rest[end + 1..].trim().to_string());
        }
        return (rest.to_string(), String::new());
    }
    if std::path::Path::new(line).exists() {
        return (line.to_string(), String::new());
    }
    match line.split_once(' ') {
        Some((a, b)) => (a.to_string(), b.trim().to_string()),
        None => (line.to_string(), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, created: i64) -> RawProc {
        RawProc { pid, ppid, create_time: created, ..Default::default() }
    }

    #[test]
    fn tree_is_leaves_first_and_skips_false_children() {
        // 10 → 11 → 12, and 13 claims 10 as parent but started before it (PID reused): not in the tree.
        let procs = vec![p(10, 1, 200_000_000_000_000_000), p(11, 10, 200_000_000_100_000_000), p(12, 11, 200_000_000_200_000_000), p(13, 10, 100)];
        let t: Vec<u32> = tree(&procs, 10).into_iter().map(|(pid, _)| pid).collect();
        assert_eq!(t, vec![12, 11, 10]);
        assert_eq!(tree(&procs, 12).len(), 1);
        assert!(tree(&procs, 99).is_empty());
    }

    #[test]
    fn tree_survives_a_cycle() {
        let procs = vec![p(20, 21, 5), p(21, 20, 5)];
        assert_eq!(tree(&procs, 20).len(), 2);
    }

    #[test]
    fn run_box_lines() {
        assert_eq!(split_command("notepad"), ("notepad".into(), "".into()));
        assert_eq!(split_command("notepad C:\\a.txt"), ("notepad".into(), "C:\\a.txt".into()));
        assert_eq!(split_command("\"C:\\Program Files\\x.exe\" -v"), ("C:\\Program Files\\x.exe".into(), "-v".into()));
        assert_eq!(split_command("  cmd  "), ("cmd".into(), "".into()));
    }

    #[test]
    fn priorities() {
        assert_eq!(priority_class("high"), Some(0x80));
        assert_eq!(priority_class("idle"), Some(0x40));
        assert_eq!(priority_class("fast"), None);
    }

    #[cfg(windows)]
    #[test]
    fn ends_a_child_and_refuses_a_wrong_start_time() {
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 30 127.0.0.1 >nul"]).spawn().unwrap();
        let pid = child.id();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let mut snap = crate::procs::Snapshotter::default();
        let procs = snap.take().unwrap();
        let me = procs.iter().find(|p| p.pid == pid).unwrap();
        let started = filetime_to_unix_ms(me.create_time);
        assert!(end(pid, started + 10_000).unwrap_err().contains("already ended"), "a wrong start time is refused");
        assert!(affinity(pid, started).unwrap().0 != 0);
        suspend(pid, started, false).unwrap();
        suspend(pid, started, true).unwrap();
        let (n, err) = end_tree(&procs, pid, started);
        assert!(err.is_none(), "{err:?}");
        assert!(n >= 1);
        let status = child.wait().unwrap();
        assert!(!status.success());
    }
}
