//! The sampler: one background thread that reads the system every tick and
//! sends the interface only what changed.
//!
//! Each tick costs one `NtQuerySystemInformation` call for every process (and
//! one for the processor times); details that never change are looked up once,
//! when a process appears. The interface keeps its own copy of the list and
//! applies each tick's patch: processes added (in full), PIDs removed, and the
//! rows whose numbers changed, as compact arrays.

use crate::nt::SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION;
use crate::procs::{filetime_to_unix_ms, DetailsCache, RawProc, Snapshotter};
use crate::system::{self, Memory};
use parking_lot::{Condvar, Mutex};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// What a process is, sent once when it appears.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcStatic {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    pub path: String,
    pub user: String,
    pub description: String,
    pub company: String,
    pub session: u32,
    /// Milliseconds since 1970.
    pub started: u64,
    pub arch: &'static str,
    pub elevated: bool,
    pub critical: bool,
}

/// Flags in [`Dyn::flags`].
pub const FLAG_SUSPENDED: u32 = 1;
pub const FLAG_HUNG: u32 = 2;
pub const FLAG_ECO: u32 = 4;
pub const FLAG_WINDOW: u32 = 8;

/// What changes, sent as a JSON array to keep ticks small:
/// `[pid, cpu %, memory (private working set), working set, commit, read B/s, write B/s, network B/s,
///   GPU %, GPU memory, threads, handles, flags, base priority, CPU time ms, bytes read, bytes written]`
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Dyn(
    pub u32,
    pub f32,
    pub u64,
    pub u64,
    pub u64,
    pub u64,
    pub u64,
    pub u64,
    pub f32,
    pub u64,
    pub u32,
    pub u32,
    pub u32,
    pub i32,
    pub u64,
    pub u64,
    pub u64,
);

/// Text that changes now and then: `[pid, window title, GPU engine]`.
pub type Texts = (u32, String, String);

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SystemSample {
    /// 0..=100 over all logical processors.
    pub cpu: f32,
    pub cpu_kernel: f32,
    pub cores: Vec<f32>,
    pub mhz: u32,
    pub memory: Memory,
    pub uptime: u64,
    pub disks: Vec<crate::perf::DiskSample>,
    pub nets: Vec<crate::net::NetSample>,
    pub gpus: Vec<crate::gpu::GpuSample>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Tick {
    pub seq: u64,
    /// Milliseconds since 1970.
    pub time: u64,
    /// The list is complete: drop everything known before applying it.
    pub full: bool,
    pub system: SystemSample,
    pub added: Vec<ProcStatic>,
    pub removed: Vec<u32>,
    pub changed: Vec<Dyn>,
    pub texts: Vec<Texts>,
    /// How long this sample took to take, in microseconds (shown in Settings › About).
    pub cost_us: u64,
}

struct Tracked {
    create_time: i64,
    cpu_time: i64,
    io_read: u64,
    io_write: u64,
    stat: ProcStatic,
    sent: Option<Dyn>,
    texts: (String, String),
    sent_texts: Option<(String, String)>,
}

/// Settings the interface changes while the sampler runs.
pub struct Control {
    /// Milliseconds between samples; 0 = paused.
    pub interval_ms: AtomicU64,
    /// The interface shows processes; when false only totals are sent (hidden window, Performance tab).
    pub want_procs: AtomicBool,
    pub force_full: AtomicBool,
    wake: Mutex<bool>,
    cv: Condvar,
}

impl Control {
    pub fn sample_now(&self) {
        *self.wake.lock() = true;
        self.cv.notify_all();
    }
}

pub type Sink = Box<dyn Fn(Tick) -> bool + Send>;

pub struct Shared {
    pub control: Control,
    pub sink: Mutex<Option<Sink>>,
    pub machine: system::Machine,
    /// The newest snapshot, for actions that need the whole tree (end process tree).
    pub latest: Mutex<Vec<RawProc>>,
    pub observers: Mutex<Vec<Box<dyn FnMut(&Observation) + Send>>>,
    /// The network event session started (it needs administrator rights).
    pub net_per_process: AtomicBool,
}

/// One tick, as alert rules and usage history see it.
pub struct Observation<'a> {
    pub time: u64,
    pub interval_s: f64,
    pub system: &'a SystemSample,
    pub procs: &'a [(&'a ProcStatic, &'a Dyn)],
}

pub fn start() -> Arc<Shared> {
    let shared = Arc::new(Shared {
        control: Control {
            interval_ms: AtomicU64::new(1000),
            want_procs: AtomicBool::new(true),
            force_full: AtomicBool::new(true),
            wake: Mutex::new(false),
            cv: Condvar::new(),
        },
        sink: Mutex::new(None),
        machine: system::machine(),
        latest: Mutex::new(Vec::new()),
        observers: Mutex::new(Vec::new()),
        net_per_process: AtomicBool::new(false),
    });
    let s = shared.clone();
    std::thread::Builder::new()
        .name("sampler".into())
        .spawn(move || Sampler::new(s).run())
        .expect("start the sampler thread");
    shared
}

pub struct Sampler {
    shared: Arc<Shared>,
    snap: Snapshotter,
    details: DetailsCache,
    tracked: HashMap<u32, Tracked>,
    cores_prev: Vec<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>,
    cores_now: Vec<SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION>,
    last: Option<Instant>,
    seq: u64,
    logical: usize,
    windows: crate::wins::WindowScan,
    eco: crate::wins::EcoCheck,
    perf: crate::perf::Perf,
    net: crate::net::Net,
    gpu: crate::gpu::Gpu,
    etw: crate::etw::NetTrace,
}

impl Sampler {
    pub fn new(shared: Arc<Shared>) -> Self {
        let logical = shared.machine.logical.max(1) as usize;
        let etw = crate::etw::NetTrace::start();
        shared.net_per_process.store(etw.running, Ordering::Relaxed);
        Self {
            shared,
            snap: Snapshotter::default(),
            details: DetailsCache::default(),
            tracked: HashMap::new(),
            cores_prev: Vec::new(),
            cores_now: Vec::new(),
            last: None,
            seq: 0,
            logical,
            windows: Default::default(),
            eco: Default::default(),
            perf: crate::perf::Perf::new(),
            net: Default::default(),
            gpu: crate::gpu::Gpu::new(),
            etw,
        }
    }

    fn run(mut self) {
        loop {
            let started = Instant::now();
            let tick = self.sample(started);
            if let Some(tick) = tick {
                let mut sink = self.shared.sink.lock();
                if let Some(send) = sink.as_ref() {
                    if !send(tick) {
                        // The page went away (reload): wait for the next subscriber.
                        *sink = None;
                    }
                }
            }
            self.wait(started);
        }
    }

    /// Sleeps until the next tick is due, or `sample_now` is called.
    fn wait(&self, started: Instant) {
        let c = &self.shared.control;
        let mut woken = c.wake.lock();
        loop {
            if *woken {
                *woken = false;
                return;
            }
            let interval = c.interval_ms.load(Ordering::Relaxed);
            if interval == 0 {
                // Paused: only a "sample now" or a new interval wakes it.
                c.cv.wait(&mut woken);
                continue;
            }
            let due = started + Duration::from_millis(interval);
            let now = Instant::now();
            if now >= due {
                return;
            }
            if c.cv.wait_for(&mut woken, due - now).timed_out() {
                return;
            }
        }
    }

    /// Takes one sample; `None` when nothing could be read.
    pub fn sample(&mut self, now: Instant) -> Option<Tick> {
        let procs = self.snap.take().ok()?;
        let dt = self.last.map(|l| now.duration_since(l).as_secs_f64()).unwrap_or(0.0);
        self.last = Some(now);
        let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);

        // ----- System totals -----
        let mut system = SystemSample::default();
        #[cfg(windows)]
        if system::processor_times(&mut self.cores_now, self.logical) {
            if self.cores_prev.len() == self.cores_now.len() {
                let mut sum = 0.0;
                let mut kernel = 0.0;
                system.cores = self
                    .cores_prev
                    .iter()
                    .zip(&self.cores_now)
                    .map(|(a, b)| {
                        let (busy, k) = system::core_usage(a, b);
                        sum += busy;
                        kernel += k;
                        busy * 100.0
                    })
                    .collect();
                let n = system.cores.len().max(1) as f32;
                system.cpu = sum / n * 100.0;
                system.cpu_kernel = kernel / n * 100.0;
            } else {
                system.cores = vec![0.0; self.cores_now.len()];
            }
            std::mem::swap(&mut self.cores_prev, &mut self.cores_now);
            system.mhz = system::current_mhz(self.logical);
        }
        #[cfg(windows)]
        {
            system.memory = system::memory();
        }
        system.uptime = system::uptime_secs();
        let (disks, lists) = self.perf.sample();
        system.disks = disks;
        system.memory.modified = lists.modified;
        system.memory.standby = lists.standby;
        system.memory.free = lists.free;
        system.memory.compressed = lists.compressed;
        system.nets = self.net.sample(dt);
        let gpu = self.gpu.sample();
        system.gpus = gpu.adapters;
        let net_by_pid = self.etw.take_rates(dt);

        let control = &self.shared.control;
        let want = control.want_procs.load(Ordering::Relaxed);
        let full = want && control.force_full.swap(false, Ordering::Relaxed);
        if full {
            for t in self.tracked.values_mut() {
                t.sent = None;
                t.sent_texts = None;
            }
        }
        let windows = self.windows.scan();
        let eco = self.eco.check(&procs);

        // ----- Processes -----
        let total_100ns = dt * 10_000_000.0 * self.logical as f64;
        let mut tick = Tick { seq: self.seq, time, full, system, ..Default::default() };
        self.seq += 1;
        let mut seen: HashMap<u32, ()> = HashMap::with_capacity(procs.len());
        for p in &procs {
            if p.pid == 0 {
                continue; // The idle "process": shown as the CPU's free share instead.
            }
            seen.insert(p.pid, ());
            let reused = self.tracked.get(&p.pid).is_some_and(|t| t.create_time != p.create_time);
            if reused {
                if want {
                    tick.removed.push(p.pid);
                }
                self.tracked.remove(&p.pid);
            }
            let tracked = self.tracked.entry(p.pid).or_insert_with(|| {
                let d = self.details.lookup(p.pid, &p.name);
                Tracked {
                    create_time: p.create_time,
                    cpu_time: p.cpu_time,
                    io_read: p.io_read,
                    io_write: p.io_write,
                    stat: ProcStatic {
                        pid: p.pid,
                        ppid: p.ppid,
                        name: p.name.clone(),
                        path: d.path,
                        user: d.user,
                        description: d.description,
                        company: d.company,
                        session: p.session,
                        started: filetime_to_unix_ms(p.create_time),
                        arch: d.arch,
                        elevated: d.elevated,
                        critical: d.critical,
                    },
                    sent: None,
                    texts: Default::default(),
                    sent_texts: None,
                }
            });
            let cpu = if total_100ns > 0.0 {
                ((p.cpu_time - tracked.cpu_time).max(0) as f64 / total_100ns * 100.0).min(100.0)
            } else {
                0.0
            };
            let rate = |now: u64, before: u64| if dt > 0.0 { (now.saturating_sub(before) as f64 / dt) as u64 } else { 0 };
            let read = rate(p.io_read, tracked.io_read);
            let write = rate(p.io_write, tracked.io_write);
            tracked.cpu_time = p.cpu_time;
            tracked.io_read = p.io_read;
            tracked.io_write = p.io_write;

            let win = windows.get(&p.pid);
            let mut flags = 0;
            if p.suspended {
                flags |= FLAG_SUSPENDED;
            }
            if let Some(w) = win {
                flags |= FLAG_WINDOW;
                if w.hung {
                    flags |= FLAG_HUNG;
                }
            }
            if eco.contains(&p.pid) {
                flags |= FLAG_ECO;
            }
            let (gpu_pct, gpu_mem, engine) = gpu.per_process.get(&p.pid).cloned().unwrap_or_default();
            let dynv = Dyn(
                p.pid,
                (cpu * 100.0).round() as f32 / 100.0,
                p.private_ws,
                p.working_set,
                p.private_bytes,
                read,
                write,
                net_by_pid.get(&p.pid).copied().unwrap_or(0),
                (gpu_pct * 10.0).round() / 10.0,
                gpu_mem,
                p.threads,
                p.handles,
                flags,
                p.base_priority,
                (p.cpu_time / 10_000) as u64,
                p.io_read,
                p.io_write,
            );
            tracked.texts = (win.map(|w| w.title.clone()).unwrap_or_default(), engine);
            if want {
                if tracked.sent.is_none() {
                    tick.added.push(tracked.stat.clone());
                }
                if tracked.sent.as_ref() != Some(&dynv) {
                    tick.changed.push(dynv.clone());
                    tracked.sent = Some(dynv);
                }
                if tracked.sent_texts.as_ref() != Some(&tracked.texts) {
                    tick.texts.push((p.pid, tracked.texts.0.clone(), tracked.texts.1.clone()));
                    tracked.sent_texts = Some(tracked.texts.clone());
                }
            } else {
                // Not sent: kept so observers (alerts, history) still see it.
                tracked.sent = None;
                tracked.sent_texts = None;
                tick.changed.push(dynv);
            }
        }
        let gone: Vec<u32> = self.tracked.keys().filter(|pid| !seen.contains_key(pid)).copied().collect();
        for pid in gone {
            let t = self.tracked.remove(&pid);
            if want && t.is_some_and(|t| t.sent.is_some() || full) {
                tick.removed.push(pid);
            }
        }

        // Alert rules and usage history see every tick, whether or not the window shows it.
        {
            let mut observers = self.shared.observers.lock();
            if !observers.is_empty() {
                let pairs: Vec<(&ProcStatic, &Dyn)> =
                    tick.changed.iter().filter_map(|d| self.tracked.get(&d.0).map(|t| (&t.stat, d))).collect();
                // Rows that didn't change this tick still count.
                let changed: std::collections::HashSet<u32> = tick.changed.iter().map(|d| d.0).collect();
                let unchanged: Vec<(&ProcStatic, &Dyn)> = if want {
                    self.tracked
                        .values()
                        .filter(|t| !changed.contains(&t.stat.pid))
                        .filter_map(|t| t.sent.as_ref().map(|d| (&t.stat, d)))
                        .collect()
                } else {
                    Vec::new()
                };
                let all: Vec<(&ProcStatic, &Dyn)> = pairs.into_iter().chain(unchanged).collect();
                let obs = Observation { time, interval_s: dt, system: &tick.system, procs: &all };
                for o in observers.iter_mut() {
                    o(&obs);
                }
            }
        }
        if !want {
            tick.changed.clear();
        }
        *self.shared.latest.lock() = procs;
        tick.cost_us = now.elapsed().as_micros() as u64;
        Some(tick)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared() -> Arc<Shared> {
        Arc::new(Shared {
            control: Control {
                interval_ms: AtomicU64::new(1000),
                want_procs: AtomicBool::new(true),
                force_full: AtomicBool::new(true),
                wake: Mutex::new(false),
                cv: Condvar::new(),
            },
            sink: Mutex::new(None),
            machine: system::machine(),
            latest: Mutex::new(Vec::new()),
            observers: Mutex::new(Vec::new()),
            net_per_process: AtomicBool::new(false),
        })
    }

    #[test]
    fn first_tick_is_full_and_later_ticks_are_patches() {
        let mut s = Sampler::new(shared());
        let t0 = Instant::now();
        let first = s.sample(t0).unwrap();
        assert!(first.full);
        assert!(first.added.len() > 10);
        assert_eq!(first.added.len(), first.changed.len(), "every new process comes with its numbers");
        let me = std::process::id();
        assert!(first.added.iter().any(|p| p.pid == me));
        assert!(first.added.iter().all(|p| p.pid != 0), "the idle process isn't listed");

        // Burn some CPU so this process shows up as changed.
        let spin = Instant::now();
        let mut x = 0u64;
        while spin.elapsed() < Duration::from_millis(150) {
            x = x.wrapping_mul(31).wrapping_add(7);
        }
        std::hint::black_box(x);
        let second = s.sample(Instant::now()).unwrap();
        assert!(!second.full);
        assert!(second.added.len() < first.added.len() / 2, "only new processes are sent again");
        assert!(second.changed.len() < first.changed.len(), "unchanged rows aren't sent");
        let mine = second.changed.iter().find(|d| d.0 == me).expect("this busy process changed");
        assert!(mine.1 > 0.0, "it used some CPU");
        assert!(second.system.cpu > 0.0 && second.system.cpu <= 100.0);
        assert_eq!(second.system.cores.len(), s.logical);

        // A full refresh sends everything again.
        s.shared.control.force_full.store(true, Ordering::Relaxed);
        let third = s.sample(Instant::now()).unwrap();
        assert!(third.full && third.added.len() > 10);
    }

    #[test]
    fn hidden_window_gets_totals_only() {
        let sh = shared();
        sh.control.want_procs.store(false, Ordering::Relaxed);
        let seen = Arc::new(Mutex::new(0usize));
        let seen2 = seen.clone();
        sh.observers.lock().push(Box::new(move |o: &Observation| *seen2.lock() = o.procs.len()));
        let mut s = Sampler::new(sh);
        let t = s.sample(Instant::now()).unwrap();
        assert!(t.added.is_empty() && t.changed.is_empty() && t.removed.is_empty());
        assert!(*seen.lock() > 10, "observers still see every process");
    }

    #[test]
    fn dyn_row_is_a_compact_array() {
        let d = Dyn(7, 1.5, 2, 3, 4, 5, 6, 7, 8.0, 9, 10, 11, 12, 8, 13, 14, 15);
        assert_eq!(serde_json::to_string(&d).unwrap(), "[7,1.5,2,3,4,5,6,7,8.0,9,10,11,12,8,13,14,15]");
    }

    /// How much one sample costs: `cargo test --release sample_cost -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn sample_cost() {
        let mut s = Sampler::new(shared());
        s.sample(Instant::now());
        let n = 50;
        let start = Instant::now();
        for _ in 0..n {
            s.sample(Instant::now());
        }
        println!("{:.2} ms per sample", start.elapsed().as_secs_f64() * 1000.0 / n as f64);
    }
}
