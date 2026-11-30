//! App history: how much CPU time, disk and network each program has used
//! since a start date, kept across runs in `%LOCALAPPDATA%\com.volti.tasq-studio\usage.json`.
//! It grows from every tick the sampler takes, whether or not a window shows.

use crate::sampler::{Dyn, Observation, ProcStatic};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

pub const APP_ID: &str = "com.volti.tasq-studio";

pub fn data_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join(APP_ID)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    pub key: String,
    pub name: String,
    pub path: String,
    pub cpu_seconds: f64,
    pub read_bytes: f64,
    pub write_bytes: f64,
    pub net_bytes: f64,
    pub gpu_seconds: f64,
    pub last_seen: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Usage {
    /// When counting started (ms since 1970).
    pub since: u64,
    pub entries: Vec<Entry>,
}

pub struct History {
    since: u64,
    by_key: HashMap<String, Entry>,
    logical: f64,
    pub dirty: bool,
}

/// Programs are counted by file; processes without one (System, Registry) by name.
pub fn key_of(p: &ProcStatic) -> String {
    if p.path.is_empty() {
        p.name.to_lowercase()
    } else {
        p.path.to_lowercase()
    }
}

impl History {
    pub fn new(logical: u32, now: u64) -> Self {
        History { since: now, by_key: HashMap::new(), logical: logical.max(1) as f64, dirty: false }
    }

    pub fn load(logical: u32, now: u64) -> Self {
        let mut h = History::new(logical, now);
        if let Ok(text) = std::fs::read_to_string(data_dir().join("usage.json")) {
            if let Ok(u) = serde_json::from_str::<Usage>(&text) {
                h.since = if u.since > 0 { u.since } else { now };
                h.by_key = u.entries.into_iter().map(|e| (e.key.clone(), e)).collect();
            }
        }
        h
    }

    pub fn observe(&mut self, o: &Observation) {
        let dt = o.interval_s;
        if dt <= 0.0 || dt > 30.0 {
            return; // The first tick, or after a long pause: nothing to add up reliably.
        }
        for (s, d) in o.procs {
            add(&mut self.by_key, s, d, dt, self.logical, o.time);
        }
        self.dirty = true;
    }

    pub fn usage(&self) -> Usage {
        let mut entries: Vec<Entry> = self.by_key.values().cloned().collect();
        entries.sort_by(|a, b| b.cpu_seconds.total_cmp(&a.cpu_seconds));
        Usage { since: self.since, entries }
    }

    pub fn reset(&mut self, now: u64) {
        self.by_key.clear();
        self.since = now;
        self.dirty = true;
    }

    pub fn save(&mut self) -> std::io::Result<()> {
        let mut u = self.usage();
        // Keep the file small: the 2,000 busiest programs.
        u.entries.truncate(2000);
        let dir = data_dir();
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join("usage.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(&u)?)?;
        std::fs::rename(tmp, dir.join("usage.json"))?;
        self.dirty = false;
        Ok(())
    }
}

fn add(map: &mut HashMap<String, Entry>, s: &ProcStatic, d: &Dyn, dt: f64, logical: f64, now: u64) {
    let cpu = d.1 as f64 / 100.0 * logical * dt;
    let read = d.5 as f64 * dt;
    let write = d.6 as f64 * dt;
    let net = d.7 as f64 * dt;
    let gpu = d.8 as f64 / 100.0 * dt;
    if cpu == 0.0 && read == 0.0 && write == 0.0 && net == 0.0 && gpu == 0.0 {
        return;
    }
    let key = key_of(s);
    let e = map.entry(key.clone()).or_insert_with(|| Entry {
        key,
        name: if s.description.is_empty() { s.name.clone() } else { s.description.clone() },
        path: s.path.clone(),
        ..Default::default()
    });
    e.cpu_seconds += cpu;
    e.read_bytes += read;
    e.write_bytes += write;
    e.net_bytes += net;
    e.gpu_seconds += gpu;
    e.last_seen = now;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sampler::SystemSample;

    #[test]
    fn adds_up_per_program() {
        let mut h = History::new(4, 1000);
        let a = ProcStatic { pid: 1, name: "a.exe".into(), path: r"C:\A\a.exe".into(), description: "App A".into(), ..Default::default() };
        let a2 = ProcStatic { pid: 2, ..a.clone() };
        // 25 % of 4 processors for 2 s = 2 CPU seconds; 1000 B/s read for 2 s.
        let d = Dyn(1, 25.0, 0, 0, 0, 1000, 0, 0, 0.0, 0, 0, 0, 0, 8, 0, 0, 0);
        let idle = Dyn(3, 0.0, 0, 0, 0, 0, 0, 0, 0.0, 0, 0, 0, 0, 8, 0, 0, 0);
        let c = ProcStatic { pid: 3, name: "idle.exe".into(), ..Default::default() };
        let sys = SystemSample::default();
        let procs = vec![(&a, &d), (&a2, &d), (&c, &idle)];
        h.observe(&Observation { time: 5000, interval_s: 2.0, system: &sys, procs: &procs });
        let u = h.usage();
        assert_eq!(u.entries.len(), 1, "two processes of one program count together; idle ones not at all");
        let e = &u.entries[0];
        assert_eq!(e.name, "App A");
        assert!((e.cpu_seconds - 4.0).abs() < 1e-9);
        assert!((e.read_bytes - 4000.0).abs() < 1e-9);
        assert_eq!(e.last_seen, 5000);
        // A long gap (sleep) adds nothing.
        h.observe(&Observation { time: 9000, interval_s: 120.0, system: &sys, procs: &procs });
        assert!((h.usage().entries[0].cpu_seconds - 4.0).abs() < 1e-9);
        h.reset(7000);
        assert!(h.usage().entries.is_empty());
        assert_eq!(h.usage().since, 7000);
    }
}
