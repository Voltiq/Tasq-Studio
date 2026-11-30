//! Physical disks: activity, transfer rates and response time.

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

pub struct Perf;

impl Perf {
    pub fn new() -> Self {
        Perf
    }
    pub fn sample(&mut self) -> Vec<DiskSample> {
        Vec::new()
    }
}
