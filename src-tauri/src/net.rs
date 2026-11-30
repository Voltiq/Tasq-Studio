//! Network adapters: send and receive rates.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetSample {
    pub id: String,
    pub sent: u64,
    pub received: u64,
}

#[derive(Default)]
pub struct Net;

impl Net {
    pub fn sample(&mut self, _dt: f64) -> Vec<NetSample> {
        Vec::new()
    }
}
