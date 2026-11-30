//! Resource-hog alerts: a process above a CPU or memory threshold, or the
//! whole system above a CPU or memory share, for a number of seconds. Checked
//! on every tick in the sampler, so they work while the window is hidden. An
//! alert fires once, then again only after the value has dropped back.

use crate::sampler::Observation;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    /// "processCpu" (%), "processMemory" (GB), "systemCpu" (%), "systemMemory" (%)
    pub kind: String,
    pub threshold: f64,
    pub seconds: f64,
    pub enabled: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: u64,
    pub time: u64,
    pub rule: String,
    pub kind: String,
    pub pid: u32,
    pub started: u64,
    pub name: String,
    pub value: f64,
}

pub fn default_rules() -> Vec<Rule> {
    let r = |id: &str, kind: &str, threshold: f64, seconds: f64, enabled: bool| Rule { id: id.into(), kind: kind.into(), threshold, seconds, enabled };
    vec![
        r("process-cpu", "processCpu", 80.0, 30.0, true),
        r("process-memory", "processMemory", 4.0, 10.0, true),
        r("system-cpu", "systemCpu", 95.0, 60.0, false),
        r("system-memory", "systemMemory", 90.0, 30.0, true),
    ]
}

#[derive(Default)]
pub struct Alerts {
    pub rules: Vec<Rule>,
    /// (rule, pid or 0) → seconds above so far
    above: HashMap<(String, u32), f64>,
    fired: HashSet<(String, u32)>,
    next_id: u64,
    pub log: Vec<Event>,
}

impl Alerts {
    pub fn new(rules: Vec<Rule>) -> Self {
        Alerts { rules, ..Default::default() }
    }

    /// The alerts that fire on this tick.
    pub fn check(&mut self, o: &Observation) -> Vec<Event> {
        let dt = o.interval_s;
        if dt <= 0.0 || dt > 30.0 {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut seen: HashSet<(String, u32)> = HashSet::new();
        let rules = self.rules.clone();
        for rule in rules.iter().filter(|r| r.enabled) {
            let mut hit = |pid: u32, started: u64, name: &str, value: f64, over: bool, this: &mut Alerts| {
                let key = (rule.id.clone(), pid);
                seen.insert(key.clone());
                if !over {
                    this.above.remove(&key);
                    this.fired.remove(&key);
                    return;
                }
                let t = this.above.entry(key.clone()).or_insert(0.0);
                *t += dt;
                if *t >= rule.seconds && !this.fired.contains(&key) {
                    this.fired.insert(key);
                    this.next_id += 1;
                    out.push(Event { id: this.next_id, time: o.time, rule: rule.id.clone(), kind: rule.kind.clone(), pid, started, name: name.to_string(), value });
                }
            };
            match rule.kind.as_str() {
                "processCpu" | "processMemory" => {
                    for (s, d) in o.procs {
                        if s.pid <= 4 {
                            continue; // The kernel and idle "processes" are no one's fault.
                        }
                        let value = if rule.kind == "processCpu" { d.1 as f64 } else { d.2 as f64 / (1u64 << 30) as f64 };
                        let name = if s.description.is_empty() { &s.name } else { &s.description };
                        hit(s.pid, s.started, name, value, value >= rule.threshold, self);
                    }
                }
                "systemCpu" => hit(0, 0, "", o.system.cpu as f64, o.system.cpu as f64 >= rule.threshold, self),
                "systemMemory" => {
                    let m = &o.system.memory;
                    let used = if m.total > 0 { (m.total - m.available) as f64 / m.total as f64 * 100.0 } else { 0.0 };
                    hit(0, 0, "", used, used >= rule.threshold, self);
                }
                _ => {}
            }
        }
        // Processes that ended start from zero if their PID comes back.
        self.above.retain(|k, _| seen.contains(k));
        self.fired.retain(|k| seen.contains(k));
        self.log.extend(out.iter().cloned());
        let n = self.log.len();
        if n > 200 {
            self.log.drain(..n - 200);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sampler::{Dyn, ProcStatic, SystemSample};

    #[test]
    fn fires_once_after_the_time_and_again_after_dropping() {
        let mut a = Alerts::new(vec![Rule { id: "c".into(), kind: "processCpu".into(), threshold: 50.0, seconds: 3.0, enabled: true }]);
        let s = ProcStatic { pid: 100, name: "hog.exe".into(), started: 9, ..Default::default() };
        let busy = Dyn(100, 90.0, 0, 0, 0, 0, 0, 0, 0.0, 0, 0, 0, 0, 8, 0, 0, 0);
        let calm = Dyn(100, 5.0, 0, 0, 0, 0, 0, 0, 0.0, 0, 0, 0, 0, 8, 0, 0, 0);
        let sys = SystemSample::default();
        let tick = |a: &mut Alerts, d: &Dyn| {
            let procs = vec![(&s, d)];
            a.check(&Observation { time: 1, interval_s: 1.0, system: &sys, procs: &procs })
        };
        assert!(tick(&mut a, &busy).is_empty());
        assert!(tick(&mut a, &busy).is_empty());
        let fired = tick(&mut a, &busy);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].pid, 100);
        assert_eq!(fired[0].name, "hog.exe");
        assert!(tick(&mut a, &busy).is_empty(), "only once while it stays high");
        tick(&mut a, &calm);
        for _ in 0..2 {
            assert!(tick(&mut a, &busy).is_empty());
        }
        assert_eq!(tick(&mut a, &busy).len(), 1, "again after dropping back");
        assert_eq!(a.log.len(), 2);
    }

    #[test]
    fn system_memory() {
        let mut a = Alerts::new(vec![Rule { id: "m".into(), kind: "systemMemory".into(), threshold: 90.0, seconds: 1.0, enabled: true }]);
        let mut sys = SystemSample::default();
        sys.memory.total = 100;
        sys.memory.available = 5;
        let procs = vec![];
        let fired = a.check(&Observation { time: 1, interval_s: 1.0, system: &sys, procs: &procs });
        assert_eq!(fired.len(), 1);
        assert!((fired[0].value - 95.0).abs() < 1e-9);
    }

    #[test]
    fn disabled_rules_stay_quiet() {
        let mut rules = default_rules();
        for r in &mut rules {
            r.enabled = false;
        }
        let mut a = Alerts::new(rules);
        let sys = SystemSample { cpu: 100.0, ..Default::default() };
        let procs = vec![];
        for _ in 0..100 {
            assert!(a.check(&Observation { time: 1, interval_s: 1.0, system: &sys, procs: &procs }).is_empty());
        }
    }
}
