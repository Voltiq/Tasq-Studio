//! Network adapters: send and receive rates from the interface counters
//! (`GetIfTable2`), and what each adapter is (`GetAdaptersAddresses`).
//! Only real, connected adapters are shown: no loopback, tunnels or the
//! filter layers Windows stacks on each card.

use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetSample {
    pub id: String,
    pub sent: u64,
    pub received: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub link_speed: u64,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    pub mac: String,
}

#[derive(Default)]
pub struct Net {
    last: HashMap<u64, (u64, u64)>,
}

struct Row {
    luid: u64,
    alias: String,
    description: String,
    if_type: u32,
    speed: u64,
    in_octets: u64,
    out_octets: u64,
    mac: Vec<u8>,
}

#[cfg(windows)]
fn rows() -> Vec<Row> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_ROW2, MIB_IF_TABLE2};
    let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    if unsafe { GetIfTable2(&mut table) } != 0 || table.is_null() {
        return Vec::new();
    }
    let n = unsafe { (*table).NumEntries } as usize;
    let first = unsafe { std::ptr::addr_of!((*table).Table) as *const MIB_IF_ROW2 };
    let text = |s: &[u16]| {
        let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
        String::from_utf16_lossy(&s[..end])
    };
    let mut out = Vec::new();
    for i in 0..n {
        let r = unsafe { &*first.add(i) };
        let flags = r.InterfaceAndOperStatusFlags._bitfield;
        let hardware = flags & 0x01 != 0;
        let filter = flags & 0x02 != 0;
        // Up, a real card, not a filter layer, not loopback (24) or a tunnel (131).
        if r.OperStatus != 1 || !hardware || filter || r.Type == 24 || r.Type == 131 {
            continue;
        }
        out.push(Row {
            luid: unsafe { r.InterfaceLuid.Value },
            alias: text(&r.Alias),
            description: text(&r.Description),
            if_type: r.Type,
            speed: r.ReceiveLinkSpeed.max(r.TransmitLinkSpeed),
            in_octets: r.InOctets,
            out_octets: r.OutOctets,
            mac: r.PhysicalAddress[..(r.PhysicalAddressLength as usize).min(32)].to_vec(),
        });
    }
    unsafe { FreeMibTable(table as *const _) };
    out
}

#[cfg(not(windows))]
fn rows() -> Vec<Row> {
    Vec::new()
}

impl Net {
    /// Rates since the last call, in bytes per second.
    pub fn sample(&mut self, dt: f64) -> Vec<NetSample> {
        let mut out = Vec::new();
        let mut next = HashMap::new();
        for r in rows() {
            let (sent, received) = match self.last.get(&r.luid) {
                Some(&(i, o)) if dt > 0.0 => (
                    (r.out_octets.saturating_sub(o) as f64 / dt) as u64,
                    (r.in_octets.saturating_sub(i) as f64 / dt) as u64,
                ),
                _ => (0, 0),
            };
            next.insert(r.luid, (r.in_octets, r.out_octets));
            out.push(NetSample { id: r.luid.to_string(), sent, received });
        }
        self.last = next;
        out
    }
}

fn kind(if_type: u32) -> &'static str {
    match if_type {
        71 => "Wi-Fi",
        6 => "Ethernet",
        243 | 244 => "Cellular",
        _ => "Network",
    }
}

/// The connected adapters, with addresses.
pub fn adapters() -> Vec<NetInfo> {
    let addrs = addresses();
    rows()
        .into_iter()
        .map(|r| {
            let (ipv4, ipv6) = addrs.get(&r.luid).cloned().unwrap_or_default();
            NetInfo {
                id: r.luid.to_string(),
                name: r.alias,
                description: r.description,
                kind: kind(r.if_type).into(),
                link_speed: r.speed,
                ipv4,
                ipv6,
                mac: r.mac.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join("-"),
            }
        })
        .collect()
}

#[cfg(windows)]
fn addresses() -> HashMap<u64, (Vec<String>, Vec<String>)> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetAdaptersAddresses, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH};
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6};
    let mut out = HashMap::new();
    let mut size = 32 * 1024u32;
    let mut buf: Vec<u64>;
    loop {
        buf = vec![0u64; size as usize / 8 + 1];
        let r = unsafe {
            GetAdaptersAddresses(AF_UNSPEC as u32, GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_SKIP_MULTICAST, std::ptr::null(), buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH, &mut size)
        };
        if r == 111 {
            continue; // ERROR_BUFFER_OVERFLOW: `size` now says how much is needed.
        }
        if r != 0 {
            return out;
        }
        break;
    }
    let mut a = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    while !a.is_null() {
        let ad = unsafe { &*a };
        let luid = unsafe { ad.Luid.Value };
        let mut v4 = Vec::new();
        let mut v6 = Vec::new();
        let mut u = ad.FirstUnicastAddress;
        while !u.is_null() {
            let ua = unsafe { &*u };
            let sa = ua.Address.lpSockaddr;
            if !sa.is_null() {
                let family = unsafe { (*sa).sa_family };
                if family == AF_INET {
                    let s = unsafe { &*(sa as *const SOCKADDR_IN) };
                    let b = unsafe { s.sin_addr.S_un.S_addr }.to_ne_bytes();
                    v4.push(format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3]));
                } else if family == AF_INET6 {
                    let s = unsafe { &*(sa as *const SOCKADDR_IN6) };
                    let b = unsafe { s.sin6_addr.u.Byte };
                    v6.push(std::net::Ipv6Addr::from(b).to_string());
                }
            }
            u = ua.Next;
        }
        out.insert(luid, (v4, v6));
        a = ad.Next;
    }
    out
}

#[cfg(not(windows))]
fn addresses() -> HashMap<u64, (Vec<String>, Vec<String>)> {
    HashMap::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rates_start_at_zero_and_adapters_match() {
        let mut n = Net::default();
        let first = n.sample(0.0);
        assert!(first.iter().all(|s| s.sent == 0 && s.received == 0));
        let info = adapters();
        for s in &first {
            assert!(info.iter().any(|i| i.id == s.id), "every sampled adapter is described");
        }
        assert_eq!(kind(71), "Wi-Fi");
    }
}
