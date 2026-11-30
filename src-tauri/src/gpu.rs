//! GPUs: engine utilisation per adapter and per process.

use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GpuSample {
    pub id: String,
    pub usage: f32,
}

#[derive(Default)]
pub struct GpuTick {
    pub adapters: Vec<GpuSample>,
    /// PID → (busiest engine %, dedicated memory, engine name)
    pub per_process: HashMap<u32, (f32, u64, String)>,
}

pub struct Gpu;

impl Gpu {
    pub fn new() -> Self {
        Gpu
    }
    pub fn sample(&mut self) -> GpuTick {
        GpuTick::default()
    }
}
