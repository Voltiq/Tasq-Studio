//! System-wide figures: CPU per logical processor, memory, counts, and the
//! facts about the machine that don't change (CPU name, cores, base speed).

use crate::nt::*;
use serde::Serialize;
use std::ffi::c_void;

/// Busy share of one processor between two readings, 0..=1.
pub fn core_usage(prev: &SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION, now: &SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION) -> (f32, f32) {
    // KernelTime includes the idle time.
    let idle = (now.IdleTime - prev.IdleTime).max(0) as f64;
    let kernel = (now.KernelTime - prev.KernelTime).max(0) as f64;
    let user = (now.UserTime - prev.UserTime).max(0) as f64;
    let total = kernel + user;
    if total <= 0.0 {
        return (0.0, 0.0);
    }
    let busy = ((total - idle) / total).clamp(0.0, 1.0);
    let kernel_busy = ((kernel - idle).max(0.0) / total).clamp(0.0, 1.0);
    (busy as f32, kernel_busy as f32)
}

#[cfg(windows)]
pub fn processor_times(buf: &mut Vec<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>, count: usize) -> bool {
    buf.resize(count, Default::default());
    let len = (count * std::mem::size_of::<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>()) as u32;
    let mut ret = 0u32;
    let status = unsafe {
        NtQuerySystemInformation(SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION_CLASS, buf.as_mut_ptr() as *mut c_void, len, &mut ret)
    };
    if status < 0 {
        return false;
    }
    buf.truncate(ret as usize / std::mem::size_of::<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>());
    true
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub total: u64,
    pub available: u64,
    pub commit_total: u64,
    pub commit_limit: u64,
    /// The system file cache (standby and modified pages included), like Task Manager's "Cached".
    pub cached: u64,
    pub paged_pool: u64,
    pub nonpaged_pool: u64,
    pub page_size: u64,
    pub handles: u32,
    pub processes: u32,
    pub threads: u32,
    /// Memory lists from performance counters (0 when unknown).
    pub modified: u64,
    pub standby: u64,
    pub free: u64,
    pub compressed: u64,
}

#[cfg(windows)]
pub fn memory() -> Memory {
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut ms: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    ms.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    unsafe { GlobalMemoryStatusEx(&mut ms) };
    let mut pi: PERFORMANCE_INFORMATION = unsafe { std::mem::zeroed() };
    pi.cb = std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32;
    unsafe { GetPerformanceInfo(&mut pi, pi.cb) };
    let page = pi.PageSize as u64;
    Memory {
        total: ms.ullTotalPhys,
        available: ms.ullAvailPhys,
        commit_total: pi.CommitTotal as u64 * page,
        commit_limit: pi.CommitLimit as u64 * page,
        cached: pi.SystemCache as u64 * page,
        paged_pool: pi.KernelPaged as u64 * page,
        nonpaged_pool: pi.KernelNonpaged as u64 * page,
        page_size: page,
        handles: pi.HandleCount,
        processes: pi.ProcessCount,
        threads: pi.ThreadCount,
        ..Default::default()
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub computer_name: String,
    pub os: String,
    pub cpu_name: String,
    pub sockets: u32,
    pub cores: u32,
    pub logical: u32,
    pub base_mhz: u32,
    pub l1_cache: u64,
    pub l2_cache: u64,
    pub l3_cache: u64,
    pub virtualization: bool,
    pub memory_total: u64,
    /// MT/s of the installed memory, from SMBIOS; 0 when unknown.
    pub memory_speed: u32,
    pub memory_slots_used: u32,
    pub memory_slots: u32,
    pub memory_form: String,
    pub hardware_reserved: u64,
    pub elevated: bool,
    pub disks: Vec<crate::perf::DiskInfo>,
    pub nets: Vec<crate::net::NetInfo>,
    pub gpus: Vec<crate::gpu::GpuInfo>,
    /// Network use per process is available (it needs administrator rights).
    pub net_per_process: bool,
}

#[cfg(windows)]
pub fn registry_string(root: windows_sys::Win32::System::Registry::HKEY, path: &str, name: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_SZ};
    let p = crate::procs::wide(path);
    let n = crate::procs::wide(name);
    let mut buf = vec![0u16; 512];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(root, p.as_ptr(), n.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr() as *mut c_void, &mut len)
    };
    if r != 0 {
        return None;
    }
    let s = &buf[..(len as usize / 2)];
    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    Some(String::from_utf16_lossy(&s[..end]).trim().to_string())
}

#[cfg(windows)]
pub fn registry_dword(root: windows_sys::Win32::System::Registry::HKEY, path: &str, name: &str) -> Option<u32> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_DWORD};
    let p = crate::procs::wide(path);
    let n = crate::procs::wide(name);
    let mut v = 0u32;
    let mut len = 4u32;
    let r = unsafe {
        RegGetValueW(root, p.as_ptr(), n.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), &mut v as *mut u32 as *mut c_void, &mut len)
    };
    (r == 0).then_some(v)
}

pub fn is_elevated() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut e: TOKEN_ELEVATION = std::mem::zeroed();
        let mut len = 0u32;
        let ok = GetTokenInformation(token, TokenElevation, &mut e as *mut _ as *mut c_void, 4, &mut len);
        CloseHandle(token);
        ok != 0 && e.TokenIsElevated != 0
    }
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
pub fn machine() -> Machine {
    use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    use windows_sys::Win32::System::SystemInformation::*;
    let mut m = Machine::default();
    let cpu_key = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0";
    m.cpu_name = registry_string(HKEY_LOCAL_MACHINE, cpu_key, "ProcessorNameString").unwrap_or_default();
    m.base_mhz = registry_dword(HKEY_LOCAL_MACHINE, cpu_key, "~MHz").unwrap_or(0);
    let nt = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let product = registry_string(HKEY_LOCAL_MACHINE, nt, "ProductName").unwrap_or_else(|| "Windows".into());
    let build: u32 = registry_string(HKEY_LOCAL_MACHINE, nt, "CurrentBuildNumber").and_then(|b| b.parse().ok()).unwrap_or(0);
    let display = registry_string(HKEY_LOCAL_MACHINE, nt, "DisplayVersion").unwrap_or_default();
    // Windows 11 still says "Windows 10" in ProductName.
    let product = if build >= 22000 { product.replace("Windows 10", "Windows 11") } else { product };
    m.os = format!("{product} {display} (build {build})").replace("  ", " ");
    m.computer_name = std::env::var("COMPUTERNAME").unwrap_or_default();
    m.elevated = is_elevated();

    // Cores, sockets and caches.
    let mut len = 0u32;
    unsafe { GetLogicalProcessorInformationEx(RelationAll, std::ptr::null_mut(), &mut len) };
    let mut buf = vec![0u8; len as usize];
    if unsafe { GetLogicalProcessorInformationEx(RelationAll, buf.as_mut_ptr() as *mut _, &mut len) } != 0 {
        let mut off = 0usize;
        while off + 8 <= len as usize {
            let rec = unsafe { &*(buf.as_ptr().add(off) as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX) };
            match rec.Relationship {
                r if r == RelationProcessorCore => {
                    m.cores += 1;
                    let p = unsafe { &rec.Anonymous.Processor };
                    for g in 0..p.GroupCount as usize {
                        let mask = unsafe { *p.GroupMask.as_ptr().add(g) }.Mask;
                        m.logical += mask.count_ones();
                    }
                }
                r if r == RelationProcessorPackage => m.sockets += 1,
                r if r == RelationCache => {
                    let c = unsafe { &rec.Anonymous.Cache };
                    match c.Level {
                        1 => m.l1_cache += c.CacheSize as u64,
                        2 => m.l2_cache += c.CacheSize as u64,
                        3 => m.l3_cache += c.CacheSize as u64,
                        _ => {}
                    }
                }
                _ => {}
            }
            if rec.Size == 0 {
                break;
            }
            off += rec.Size as usize;
        }
    }
    if m.logical == 0 {
        m.logical = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
    }
    m.virtualization = unsafe { windows_sys::Win32::System::Threading::IsProcessorFeaturePresent(21) } != 0; // PF_VIRT_FIRMWARE_ENABLED

    let mem = memory();
    m.memory_total = mem.total;
    let mut installed_kb = 0u64;
    if unsafe { GetPhysicallyInstalledSystemMemory(&mut installed_kb) } != 0 && installed_kb * 1024 > mem.total {
        m.hardware_reserved = installed_kb * 1024 - mem.total;
    }
    let smb = smbios_memory();
    m.memory_speed = smb.speed;
    m.memory_slots = smb.slots;
    m.memory_slots_used = smb.used;
    m.memory_form = smb.form;
    m.disks = crate::perf::disks();
    m.nets = crate::net::adapters();
    m.gpus = crate::gpu::adapters();
    m
}

#[derive(Default, Debug, PartialEq)]
pub struct SmbiosMemory {
    pub speed: u32,
    pub slots: u32,
    pub used: u32,
    pub form: String,
}

#[cfg(windows)]
fn smbios_memory() -> SmbiosMemory {
    use windows_sys::Win32::System::SystemInformation::GetSystemFirmwareTable;
    const RSMB: u32 = u32::from_be_bytes(*b"RSMB");
    let size = unsafe { GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0) };
    if size == 0 {
        return Default::default();
    }
    let mut buf = vec![0u8; size as usize];
    unsafe { GetSystemFirmwareTable(RSMB, 0, buf.as_mut_ptr(), size) };
    // RawSMBIOSData: 8-byte header, then the table.
    if buf.len() < 8 {
        return Default::default();
    }
    parse_smbios_memory(&buf[8..])
}

/// Reads the memory devices (type 17 structures) of an SMBIOS table.
pub fn parse_smbios_memory(table: &[u8]) -> SmbiosMemory {
    let mut out = SmbiosMemory::default();
    let mut i = 0usize;
    while i + 4 <= table.len() {
        let kind = table[i];
        let len = table[i + 1] as usize;
        if len < 4 || i + len > table.len() {
            break;
        }
        let s = &table[i..i + len];
        if kind == 17 && len >= 0x17 {
            out.slots += 1;
            let size = u16::from_le_bytes([s[0x0C], s[0x0D]]);
            if size != 0 && size != 0xFFFF {
                out.used += 1;
                let speed = u16::from_le_bytes([s[0x15], s[0x16]]) as u32;
                let configured = if len >= 0x22 { u16::from_le_bytes([s[0x20], s[0x21]]) as u32 } else { 0 };
                let v = if configured != 0 && configured != 0xFFFF { configured } else { speed };
                if v != 0xFFFF {
                    out.speed = out.speed.max(v);
                }
                if out.form.is_empty() {
                    out.form = match s[0x0E] {
                        0x09 => "DIMM",
                        0x0D => "SODIMM",
                        0x0F => "FB-DIMM",
                        0x0B => "Row of chips",
                        _ => "",
                    }
                    .to_string();
                }
            }
        }
        if kind == 127 {
            break;
        }
        // Skip the formatted part, then the strings, which end with a double zero.
        let mut j = i + len;
        while j + 1 < table.len() && !(table[j] == 0 && table[j + 1] == 0) {
            j += 1;
        }
        i = j + 2;
    }
    out
}

/// Current speed of the processors in MHz, as Windows' power manager reports it.
#[cfg(windows)]
pub fn current_mhz(count: usize) -> u32 {
    use windows_sys::Win32::System::Power::{CallNtPowerInformation, ProcessorInformation, PROCESSOR_POWER_INFORMATION};
    let mut info = vec![unsafe { std::mem::zeroed::<PROCESSOR_POWER_INFORMATION>() }; count.max(1)];
    let len = (info.len() * std::mem::size_of::<PROCESSOR_POWER_INFORMATION>()) as u32;
    let status = unsafe { CallNtPowerInformation(ProcessorInformation, std::ptr::null(), 0, info.as_mut_ptr() as *mut c_void, len) };
    if status != 0 {
        return 0;
    }
    info.iter().map(|p| p.CurrentMhz).max().unwrap_or(0)
}

pub fn uptime_secs() -> u64 {
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::System::SystemInformation::GetTickCount64() / 1000
    }
    #[cfg(not(windows))]
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_from_times() {
        let a = SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION { IdleTime: 0, KernelTime: 0, UserTime: 0, ..Default::default() };
        // 100 units passed: 60 idle, kernel 80 (incl. idle), user 20 → 40 % busy, 20 % in kernel.
        let b = SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION { IdleTime: 60, KernelTime: 80, UserTime: 20, ..Default::default() };
        let (busy, kernel) = core_usage(&a, &b);
        assert!((busy - 0.4).abs() < 1e-6);
        assert!((kernel - 0.2).abs() < 1e-6);
        assert_eq!(core_usage(&a, &a), (0.0, 0.0));
    }

    #[test]
    fn reads_this_machine() {
        let m = machine();
        assert!(m.logical >= 1 && m.cores >= 1 && m.cores <= m.logical);
        assert!(!m.cpu_name.is_empty());
        let mem = memory();
        assert!(mem.total > 0 && mem.available <= mem.total);
        assert!(mem.processes > 10 && mem.threads > mem.processes);
        let mut times = Vec::new();
        assert!(processor_times(&mut times, m.logical as usize));
        assert_eq!(times.len(), m.logical as usize);
    }

    #[test]
    fn smbios_memory_devices() {
        // Two type-17 records (one filled: 16 GB at 3200 MT/s, SODIMM; one empty), then the end marker.
        let mut t = Vec::new();
        for filled in [true, false] {
            let mut s = vec![0u8; 0x22];
            s[0] = 17;
            s[1] = 0x22;
            if filled {
                s[0x0C..0x0E].copy_from_slice(&16384u16.to_le_bytes());
                s[0x0E] = 0x0D;
                s[0x15..0x17].copy_from_slice(&3200u16.to_le_bytes());
                s[0x20..0x22].copy_from_slice(&2933u16.to_le_bytes());
            }
            t.extend_from_slice(&s);
            t.extend_from_slice(b"DIMM 0\0\0");
        }
        t.extend_from_slice(&[127, 4, 0, 0, 0, 0]);
        let m = parse_smbios_memory(&t);
        assert_eq!(m, SmbiosMemory { speed: 2933, slots: 2, used: 1, form: "SODIMM".into() });
    }
}
