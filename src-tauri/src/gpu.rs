//! GPUs, the way Task Manager reads them: the `GPU Engine` performance
//! counters give each process's use of each engine (3D, Copy, Video Decode…)
//! on each adapter; `GPU Process Memory` and `GPU Adapter Memory` give memory.
//! Adapter names, memory sizes and driver versions come from DXGI.

use crate::pdh::Query;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Engine {
    pub name: String,
    pub usage: f32,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GpuSample {
    pub id: String,
    pub usage: f32,
    pub engines: Vec<Engine>,
    pub dedicated_used: u64,
    pub shared_used: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub id: String,
    pub name: String,
    pub dedicated: u64,
    pub shared: u64,
    pub driver: String,
}

#[derive(Default)]
pub struct GpuTick {
    pub adapters: Vec<GpuSample>,
    /// PID → (busiest engine %, dedicated memory, "GPU 0 - 3D")
    pub per_process: HashMap<u32, (f32, u64, String)>,
}

/// The parts of a counter instance name: "pid_1234_luid_0x00000000_0x0000D1A5_phys_0_eng_3_engtype_VideoDecode".
#[derive(Debug, PartialEq)]
pub struct Instance {
    pub pid: Option<u32>,
    /// "0x00000000_0x0000d1a5" (lower case), the adapter.
    pub luid: String,
    pub engine: Option<u32>,
    pub engine_type: Option<String>,
}

pub fn parse_instance(name: &str) -> Option<Instance> {
    let parts: Vec<&str> = name.split('_').collect();
    let mut i = 0;
    let mut out = Instance { pid: None, luid: String::new(), engine: None, engine_type: None };
    while i < parts.len() {
        match parts[i] {
            "pid" => {
                out.pid = parts.get(i + 1)?.parse().ok();
                i += 2;
            }
            "luid" => {
                out.luid = format!("{}_{}", parts.get(i + 1)?, parts.get(i + 2)?).to_lowercase();
                i += 3;
            }
            "eng" => {
                out.engine = parts.get(i + 1)?.parse().ok();
                i += 2;
            }
            "engtype" => {
                // The rest is the type, which may itself contain underscores ("Compute_0").
                let t = parts[i + 1..].join("_");
                out.engine_type = Some(if t.is_empty() { "Other".into() } else { t });
                break;
            }
            _ => i += 1,
        }
    }
    (!out.luid.is_empty()).then_some(out)
}

/// "VideoDecode" → "Video Decode", as Task Manager labels engines.
pub fn engine_label(t: &str) -> String {
    let mut s = String::new();
    let chars: Vec<char> = t.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 && c.is_uppercase() && chars[i - 1].is_lowercase() {
            s.push(' ');
        }
        s.push(if c == '_' { ' ' } else { c });
    }
    s
}

pub struct Gpu {
    q: Query,
    engine: Option<usize>,
    proc_mem: Option<usize>,
    dedicated: Option<usize>,
    shared: Option<usize>,
    /// Adapter LUIDs in DXGI order (index = "GPU n").
    order: Vec<String>,
}

impl Gpu {
    pub fn new() -> Self {
        let (q, s) = Query::new(&[
            r"\GPU Engine(*)\Utilization Percentage",
            r"\GPU Process Memory(*)\Dedicated Usage",
            r"\GPU Adapter Memory(*)\Dedicated Usage",
            r"\GPU Adapter Memory(*)\Shared Usage",
        ]);
        Gpu { q, engine: s[0], proc_mem: s[1], dedicated: s[2], shared: s[3], order: adapters().into_iter().map(|a| a.id).collect() }
    }

    pub fn sample(&mut self) -> GpuTick {
        if self.engine.is_none() || !self.q.collect() {
            return GpuTick::default();
        }
        // (luid, engine index) → (type, summed use); (pid, luid, engine) → use
        let mut engines: HashMap<(String, u32), (String, f64)> = HashMap::new();
        let mut per_proc: HashMap<u32, HashMap<(String, u32), f64>> = HashMap::new();
        for (name, v) in self.q.values(self.engine) {
            let Some(inst) = parse_instance(&name) else { continue };
            if !self.order.is_empty() && !self.order.contains(&inst.luid) {
                continue; // Software renderers and the like.
            }
            let key = (inst.luid.clone(), inst.engine.unwrap_or(0));
            let e = engines.entry(key.clone()).or_insert_with(|| (inst.engine_type.clone().unwrap_or_default(), 0.0));
            e.1 += v;
            if let Some(pid) = inst.pid {
                *per_proc.entry(pid).or_default().entry(key).or_default() += v;
            }
        }
        let index_of = |luid: &str, order: &mut Vec<String>| -> usize {
            match order.iter().position(|l| l == luid) {
                Some(i) => i,
                None => {
                    order.push(luid.to_string());
                    order.len() - 1
                }
            }
        };

        let mut adapters: HashMap<String, GpuSample> = HashMap::new();
        for ((luid, _), (kind, v)) in &engines {
            let a = adapters.entry(luid.clone()).or_insert_with(|| GpuSample { id: luid.clone(), ..Default::default() });
            let label = engine_label(kind);
            let v = v.min(100.0) as f32;
            match a.engines.iter_mut().find(|e| e.name == label) {
                // Several engines of one type: the busiest one stands for the type.
                Some(e) => e.usage = e.usage.max(v),
                None => a.engines.push(Engine { name: label, usage: v }),
            }
            a.usage = a.usage.max(v);
        }
        for (name, v) in self.q.values(self.dedicated) {
            if let Some(inst) = parse_instance(&name) {
                if let Some(a) = adapters.get_mut(&inst.luid) {
                    a.dedicated_used += v.max(0.0) as u64;
                }
            }
        }
        for (name, v) in self.q.values(self.shared) {
            if let Some(inst) = parse_instance(&name) {
                if let Some(a) = adapters.get_mut(&inst.luid) {
                    a.shared_used += v.max(0.0) as u64;
                }
            }
        }
        let mut mem: HashMap<u32, u64> = HashMap::new();
        for (name, v) in self.q.values(self.proc_mem) {
            if let Some(Instance { pid: Some(pid), .. }) = parse_instance(&name) {
                *mem.entry(pid).or_default() += v.max(0.0) as u64;
            }
        }

        let mut tick = GpuTick::default();
        for (pid, uses) in per_proc {
            let best = uses.iter().max_by(|a, b| a.1.total_cmp(b.1));
            let Some(((luid, eng), v)) = best else { continue };
            let label = engines.get(&(luid.clone(), *eng)).map(|e| engine_label(&e.0)).unwrap_or_default();
            let n = index_of(luid, &mut self.order);
            let engine = if *v > 0.0 { format!("GPU {n} - {label}") } else { String::new() };
            tick.per_process.insert(pid, ((*v).min(100.0) as f32, mem.get(&pid).copied().unwrap_or(0), engine));
        }
        for (pid, m) in mem {
            tick.per_process.entry(pid).or_insert((0.0, m, String::new())).1 = m;
        }
        let mut list: Vec<GpuSample> = adapters.into_values().collect();
        for a in &mut list {
            a.engines.sort_by(|x, y| x.name.cmp(&y.name));
        }
        list.sort_by_key(|a| index_of(&a.id, &mut self.order));
        tick.adapters = list;
        tick
    }
}

/// The hardware GPUs (no software renderers), in DXGI order.
#[cfg(windows)]
pub fn adapters() -> Vec<GpuInfo> {
    use std::ffi::c_void;
    #[repr(C)]
    struct Guid(u32, u16, u16, [u8; 8]);
    #[repr(C)]
    struct Desc1 {
        description: [u16; 128],
        vendor: u32,
        device: u32,
        subsys: u32,
        revision: u32,
        dedicated_video: usize,
        dedicated_system: usize,
        shared_system: usize,
        luid_low: u32,
        luid_high: i32,
        flags: u32,
    }
    #[link(name = "dxgi")]
    extern "system" {
        fn CreateDXGIFactory1(riid: *const Guid, factory: *mut *mut c_void) -> i32;
    }
    type Vtbl = *const *const c_void;
    unsafe fn method<T>(obj: *mut c_void, index: usize) -> T {
        let vtbl = *(obj as *const Vtbl);
        std::mem::transmute_copy(&*vtbl.add(index))
    }
    unsafe fn release(obj: *mut c_void) {
        let f: unsafe extern "system" fn(*mut c_void) -> u32 = method(obj, 2);
        f(obj);
    }
    const IID_FACTORY1: Guid = Guid(0x770aae78, 0xf26f, 0x4dba, [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87]);
    const IID_DEVICE: Guid = Guid(0x54ec77fa, 0x1377, 0x44e6, [0x8c, 0x32, 0x88, 0xfd, 0x5f, 0x44, 0xc8, 0x4c]);

    let mut out = Vec::new();
    unsafe {
        let mut factory: *mut c_void = std::ptr::null_mut();
        if CreateDXGIFactory1(&IID_FACTORY1, &mut factory) < 0 || factory.is_null() {
            return out;
        }
        let enum_adapters1: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32 = method(factory, 12);
        for i in 0..16 {
            let mut adapter: *mut c_void = std::ptr::null_mut();
            if enum_adapters1(factory, i, &mut adapter) < 0 || adapter.is_null() {
                break;
            }
            let get_desc1: unsafe extern "system" fn(*mut c_void, *mut Desc1) -> i32 = method(adapter, 10);
            let mut d: Desc1 = std::mem::zeroed();
            if get_desc1(adapter, &mut d) >= 0 && d.flags & 2 == 0 {
                let end = d.description.iter().position(|&c| c == 0).unwrap_or(128);
                let check: unsafe extern "system" fn(*mut c_void, *const Guid, *mut i64) -> i32 = method(adapter, 9);
                let mut v = 0i64;
                let driver = if check(adapter, &IID_DEVICE, &mut v) >= 0 {
                    let hi = (v >> 32) as u32;
                    let lo = v as u32;
                    format!("{}.{}.{}.{}", hi >> 16, hi & 0xffff, lo >> 16, lo & 0xffff)
                } else {
                    String::new()
                };
                let id = format!("0x{:08x}_0x{:08x}", d.luid_high as u32, d.luid_low);
                if !out.iter().any(|g: &GpuInfo| g.id == id) {
                    out.push(GpuInfo {
                        id,
                        name: String::from_utf16_lossy(&d.description[..end]).trim().to_string(),
                        dedicated: d.dedicated_video as u64,
                        shared: d.shared_system as u64,
                        driver,
                    });
                }
            }
            release(adapter);
        }
        release(factory);
    }
    out
}

#[cfg(not(windows))]
pub fn adapters() -> Vec<GpuInfo> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_names() {
        let i = parse_instance("pid_1234_luid_0x00000000_0x0000D1A5_phys_0_eng_3_engtype_VideoDecode").unwrap();
        assert_eq!(i, Instance { pid: Some(1234), luid: "0x00000000_0x0000d1a5".into(), engine: Some(3), engine_type: Some("VideoDecode".into()) });
        let m = parse_instance("luid_0x00000000_0x0000D1A5_phys_0").unwrap();
        assert_eq!(m.pid, None);
        assert_eq!(m.luid, "0x00000000_0x0000d1a5");
        let c = parse_instance("pid_8_luid_0x0_0x1_phys_0_eng_9_engtype_Compute_1").unwrap();
        assert_eq!(c.engine_type.as_deref(), Some("Compute_1"));
        assert!(parse_instance("_Total").is_none());
        assert_eq!(engine_label("VideoDecode"), "Video Decode");
        assert_eq!(engine_label("3D"), "3D");
        assert_eq!(engine_label("Compute_1"), "Compute 1");
    }

    #[test]
    fn reads_this_pc() {
        let a = adapters();
        for g in &a {
            assert!(!g.name.is_empty());
            assert!(g.id.starts_with("0x"));
        }
        let mut gpu = Gpu::new();
        gpu.sample();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let start = std::time::Instant::now();
        let t = gpu.sample();
        println!("GPU sample: {:?}, {} adapters, {} processes", start.elapsed(), t.adapters.len(), t.per_process.len());
        if !a.is_empty() {
            assert!(!t.adapters.is_empty(), "a GPU with engine counters");
            assert!(t.adapters.iter().all(|x| a.iter().any(|g| g.id == x.id)), "PDH and DXGI agree on adapter ids");
        }
    }
}
