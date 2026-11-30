//! Physical disks (activity, transfer rates, response time) and the memory
//! lists (modified, standby, free) from performance counters, plus what each
//! disk is: model, SSD or HDD, bus, size.

use crate::pdh::Query;
use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiskSample {
    pub id: String,
    pub active: f32,
    pub read: u64,
    pub write: u64,
    pub response_ms: f32,
}

#[derive(Clone, Debug, Default)]
pub struct MemoryLists {
    pub modified: u64,
    pub standby: u64,
    pub free: u64,
    pub compressed: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub id: String,
    pub index: u32,
    pub letters: String,
    pub model: String,
    pub kind: String,
    pub size: u64,
    pub system: bool,
    pub page_file: bool,
}

pub struct Perf {
    q: Query,
    idle: Option<usize>,
    read: Option<usize>,
    write: Option<usize>,
    xfer: Option<usize>,
    modified: Option<usize>,
    standby: [Option<usize>; 3],
    free: Option<usize>,
}

const PATHS: &[&str] = &[
    r"\PhysicalDisk(*)\% Idle Time",
    r"\PhysicalDisk(*)\Disk Read Bytes/sec",
    r"\PhysicalDisk(*)\Disk Write Bytes/sec",
    r"\PhysicalDisk(*)\Avg. Disk sec/Transfer",
    r"\Memory\Modified Page List Bytes",
    r"\Memory\Standby Cache Reserve Bytes",
    r"\Memory\Standby Cache Normal Priority Bytes",
    r"\Memory\Standby Cache Core Bytes",
    r"\Memory\Free & Zero Page List Bytes",
];

/// "0 C: D:" → (0, "C: D:"); "_Total" → None.
pub fn parse_disk_instance(name: &str) -> Option<(u32, String)> {
    let mut parts = name.splitn(2, ' ');
    let index = parts.next()?.parse().ok()?;
    Some((index, parts.next().unwrap_or("").trim().to_string()))
}

impl Perf {
    pub fn new() -> Self {
        let (q, s) = Query::new(PATHS);
        Perf { q, idle: s[0], read: s[1], write: s[2], xfer: s[3], modified: s[4], standby: [s[5], s[6], s[7]], free: s[8] }
    }

    pub fn sample(&mut self) -> (Vec<DiskSample>, MemoryLists) {
        if !self.q.collect() {
            return Default::default();
        }
        let mut disks: Vec<DiskSample> = Vec::new();
        let entry = |name: &str, disks: &mut Vec<DiskSample>| -> Option<usize> {
            let (index, _) = parse_disk_instance(name)?;
            let id = index.to_string();
            Some(match disks.iter().position(|d| d.id == id) {
                Some(i) => i,
                None => {
                    disks.push(DiskSample { id, ..Default::default() });
                    disks.len() - 1
                }
            })
        };
        for (name, v) in self.q.values(self.idle) {
            if let Some(i) = entry(&name, &mut disks) {
                disks[i].active = (100.0 - v).clamp(0.0, 100.0) as f32;
            }
        }
        for (name, v) in self.q.values(self.read) {
            if let Some(i) = entry(&name, &mut disks) {
                disks[i].read = v.max(0.0) as u64;
            }
        }
        for (name, v) in self.q.values(self.write) {
            if let Some(i) = entry(&name, &mut disks) {
                disks[i].write = v.max(0.0) as u64;
            }
        }
        for (name, v) in self.q.values(self.xfer) {
            if let Some(i) = entry(&name, &mut disks) {
                disks[i].response_ms = (v * 1000.0) as f32;
            }
        }
        disks.sort_by_key(|d| d.id.parse::<u32>().unwrap_or(0));
        let get = |s| self.q.value(s).unwrap_or(0.0).max(0.0) as u64;
        let lists = MemoryLists {
            modified: get(self.modified),
            standby: self.standby.iter().map(|&s| get(s)).sum(),
            free: get(self.free),
            compressed: 0,
        };
        (disks, lists)
    }
}

/// Describes the physical disks Windows counts, by asking each drive.
pub fn disks() -> Vec<DiskInfo> {
    // An instant (not a rate) counter, so one collection lists every disk.
    let (mut q, s) = Query::new(&[r"\PhysicalDisk(*)\Current Disk Queue Length"]);
    q.collect();
    let system_drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).to_uppercase();
    let mut out: Vec<DiskInfo> = q
        .values(s[0])
        .into_iter()
        .filter_map(|(name, _)| parse_disk_instance(&name))
        .map(|(index, letters)| {
            let (model, kind, size) = describe(index);
            let page_file = letters.split_whitespace().any(|l| has_page_file(l));
            DiskInfo {
                id: index.to_string(),
                index,
                system: letters.to_uppercase().split_whitespace().any(|l| l == system_drive),
                letters,
                model,
                kind,
                size,
                page_file,
            }
        })
        .collect();
    out.sort_by_key(|d| d.index);
    out.dedup_by_key(|d| d.index);
    out
}

#[cfg(windows)]
fn has_page_file(letter: &str) -> bool {
    use windows_sys::Win32::Storage::FileSystem::{GetFileAttributesW, INVALID_FILE_ATTRIBUTES};
    let w = crate::procs::wide(&format!("{letter}\\pagefile.sys"));
    unsafe { GetFileAttributesW(w.as_ptr()) != INVALID_FILE_ATTRIBUTES }
}

#[cfg(not(windows))]
fn has_page_file(_: &str) -> bool {
    false
}

/// (model, "SSD (NVMe)" / "SSD" / "HDD" / …, size in bytes) of \\.\PhysicalDriveN.
#[cfg(windows)]
fn describe(index: u32) -> (String, String, u64) {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows_sys::Win32::System::IO::DeviceIoControl;
    const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
    const IOCTL_DISK_GET_DRIVE_GEOMETRY_EX: u32 = 0x0007_00A0;
    let path = crate::procs::wide(&format!(r"\\.\PhysicalDrive{index}"));
    // No access rights needed for these queries, so no administrator rights either.
    let h = unsafe { CreateFileW(path.as_ptr(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut()) };
    if h == INVALID_HANDLE_VALUE {
        return (String::new(), String::new(), 0);
    }
    let query = |property: u32, out: &mut [u8]| -> bool {
        let q: [u32; 3] = [property, 0, 0]; // PropertyId, PropertyStandardQuery, AdditionalParameters
        let mut ret = 0u32;
        unsafe {
            DeviceIoControl(h, IOCTL_STORAGE_QUERY_PROPERTY, q.as_ptr() as *const _, 12, out.as_mut_ptr() as *mut _, out.len() as u32, &mut ret, std::ptr::null_mut()) != 0
        }
    };
    let mut desc = vec![0u8; 1024];
    let mut model = String::new();
    let mut bus = 0u32;
    let mut removable = false;
    if query(0, &mut desc) {
        let u32_at = |o: usize| u32::from_le_bytes([desc[o], desc[o + 1], desc[o + 2], desc[o + 3]]);
        removable = desc[10] != 0;
        bus = u32_at(28);
        let text_at = |off: u32| -> String {
            let off = off as usize;
            if off == 0 || off >= desc.len() {
                return String::new();
            }
            let end = desc[off..].iter().position(|&b| b == 0).map(|e| off + e).unwrap_or(desc.len());
            String::from_utf8_lossy(&desc[off..end]).trim().to_string()
        };
        let vendor = text_at(u32_at(12));
        let product = text_at(u32_at(16));
        model = if vendor.is_empty() || product.starts_with(&vendor) { product } else { format!("{vendor} {product}") };
    }
    let mut seek = vec![0u8; 12];
    let ssd = query(7, &mut seek).then(|| seek[8] == 0);
    let mut geo = vec![0u8; 256];
    let mut ret = 0u32;
    let size = if unsafe {
        DeviceIoControl(h, IOCTL_DISK_GET_DRIVE_GEOMETRY_EX, std::ptr::null(), 0, geo.as_mut_ptr() as *mut _, geo.len() as u32, &mut ret, std::ptr::null_mut())
    } != 0
    {
        u64::from_le_bytes(geo[24..32].try_into().unwrap())
    } else {
        0
    };
    unsafe { CloseHandle(h) };
    (model, disk_kind(bus, ssd, removable).into(), size)
}

#[cfg(not(windows))]
fn describe(_index: u32) -> (String, String, u64) {
    (String::new(), String::new(), 0)
}

pub fn disk_kind(bus: u32, ssd: Option<bool>, removable: bool) -> &'static str {
    match (bus, ssd) {
        (15, _) => "Virtual",
        (7, _) => "USB",
        _ if removable => "Removable",
        (17, _) => "SSD (NVMe)",
        (_, Some(true)) => "SSD",
        (_, Some(false)) => "HDD",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_names() {
        assert_eq!(parse_disk_instance("0 C:"), Some((0, "C:".into())));
        assert_eq!(parse_disk_instance("2 D: E:"), Some((2, "D: E:".into())));
        assert_eq!(parse_disk_instance("1"), Some((1, "".into())));
        assert_eq!(parse_disk_instance("_Total"), None);
        assert_eq!(disk_kind(17, Some(true), false), "SSD (NVMe)");
        assert_eq!(disk_kind(11, Some(false), false), "HDD");
    }

    #[test]
    fn describes_this_pc() {
        let d = disks();
        assert!(!d.is_empty());
        assert!(d.iter().any(|x| x.system), "the Windows disk is found: {d:?}");
        assert!(d.iter().all(|x| x.size > 0 || x.model.is_empty()));
        let mut p = Perf::new();
        p.sample();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let (samples, lists) = p.sample();
        assert_eq!(samples.len(), d.len());
        assert!(lists.free + lists.standby > 0);
    }
}
