//! Windows performance counters (PDH), read by their English names so they
//! work on every display language. Wildcard counters ("GPU Engine(*)") give
//! one value per instance, re-listed on every collection.

#[cfg(windows)]
use windows_sys::Win32::System::Performance::*;

pub struct Query {
    #[cfg(windows)]
    query: PDH_HQUERY,
    #[cfg(windows)]
    counters: Vec<PDH_HCOUNTER>,
    /// Rate counters need two collections before they mean anything.
    pub collections: u32,
}

// PDH handles may be used from any thread, one at a time; the sampler owns them.
unsafe impl Send for Query {}

impl Query {
    /// Opens a query with these counter paths; ones that don't exist on this PC are left out (None).
    #[cfg(windows)]
    pub fn new(paths: &[&str]) -> (Self, Vec<Option<usize>>) {
        let mut query: PDH_HQUERY = std::ptr::null_mut();
        let ok = unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } == 0;
        let mut q = Query { query: if ok { query } else { std::ptr::null_mut() }, counters: Vec::new(), collections: 0 };
        let mut slots = Vec::new();
        for path in paths {
            if !ok {
                slots.push(None);
                continue;
            }
            let w = crate::procs::wide(path);
            let mut c: PDH_HCOUNTER = std::ptr::null_mut();
            if unsafe { PdhAddEnglishCounterW(q.query, w.as_ptr(), 0, &mut c) } == 0 {
                slots.push(Some(q.counters.len()));
                q.counters.push(c);
            } else {
                slots.push(None);
            }
        }
        (q, slots)
    }

    #[cfg(not(windows))]
    pub fn new(paths: &[&str]) -> (Self, Vec<Option<usize>>) {
        (Query { collections: 0 }, paths.iter().map(|_| None).collect())
    }

    pub fn collect(&mut self) -> bool {
        #[cfg(windows)]
        {
            if self.query.is_null() {
                return false;
            }
            let ok = unsafe { PdhCollectQueryData(self.query) } == 0;
            if ok {
                self.collections += 1;
            }
            ok && self.collections >= 2
        }
        #[cfg(not(windows))]
        false
    }

    /// Every instance of counter `slot` as (instance name, value).
    #[cfg(windows)]
    pub fn values(&self, slot: Option<usize>) -> Vec<(String, f64)> {
        let Some(i) = slot else { return Vec::new() };
        let c = self.counters[i];
        let mut size = 0u32;
        let mut count = 0u32;
        let fmt = PDH_FMT_DOUBLE | 0x8000; // PDH_FMT_NOCAP100: GPU engines can briefly read over 100
        let r = unsafe { PdhGetFormattedCounterArrayW(c, fmt, &mut size, &mut count, std::ptr::null_mut()) };
        if r != PDH_MORE_DATA || size == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u64; size as usize / 8 + 1];
        let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
        if unsafe { PdhGetFormattedCounterArrayW(c, fmt, &mut size, &mut count, items) } != 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count as usize);
        for k in 0..count as usize {
            let item = unsafe { &*items.add(k) };
            // Instances whose value isn't valid yet (new this collection) are skipped.
            if item.FmtValue.CStatus != 0 && item.FmtValue.CStatus != 1 {
                continue;
            }
            let name = unsafe {
                let mut n = 0;
                while *item.szName.add(n) != 0 {
                    n += 1;
                }
                String::from_utf16_lossy(std::slice::from_raw_parts(item.szName, n))
            };
            out.push((name, unsafe { item.FmtValue.Anonymous.doubleValue }));
        }
        out
    }

    #[cfg(not(windows))]
    pub fn values(&self, _slot: Option<usize>) -> Vec<(String, f64)> {
        Vec::new()
    }

    /// The value of a counter with one instance (or the first).
    pub fn value(&self, slot: Option<usize>) -> Option<f64> {
        self.values(slot).first().map(|(_, v)| *v)
    }
}

impl Drop for Query {
    fn drop(&mut self) {
        #[cfg(windows)]
        if !self.query.is_null() {
            unsafe { PdhCloseQuery(self.query) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_counters() {
        let (mut q, slots) = Query::new(&[r"\Processor(_Total)\% Processor Time", r"\PhysicalDisk(*)\% Idle Time", r"\No Such Object\Nothing"]);
        assert!(slots[0].is_some() && slots[2].is_none());
        q.collect();
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(q.collect());
        let cpu = q.value(slots[0]).expect("total CPU");
        assert!((0.0..=100.0).contains(&cpu));
        assert!(!q.values(slots[1]).is_empty(), "at least one physical disk");
    }
}
