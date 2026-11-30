//! Network use per process.

use std::collections::HashMap;

pub struct NetTrace;

impl NetTrace {
    pub fn start() -> Self {
        NetTrace
    }
    pub fn take_rates(&mut self, _dt: f64) -> HashMap<u32, u64> {
        HashMap::new()
    }
}
