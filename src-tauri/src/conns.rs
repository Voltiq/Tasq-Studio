//! Open network connections and listening ports, with the process that owns
//! each (`GetExtendedTcpTable` / `GetExtendedUdpTable`). No administrator
//! rights needed.

use serde::Serialize;
use std::net::{Ipv4Addr, Ipv6Addr};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub protocol: &'static str,
    pub local: String,
    pub remote: String,
    pub state: &'static str,
    pub pid: u32,
}

pub fn tcp_state(s: u32) -> &'static str {
    match s {
        1 => "Closed",
        2 => "Listening",
        3 => "SYN sent",
        4 => "SYN received",
        5 => "Established",
        6 | 7 => "Finishing",
        8 => "Close wait",
        9 => "Closing",
        10 => "Last ACK",
        11 => "Time wait",
        _ => "",
    }
}

fn port(raw: u32) -> u16 {
    u16::from_be(raw as u16)
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn v6(b: &[u8], o: usize) -> Ipv6Addr {
    let a: [u8; 16] = b[o..o + 16].try_into().unwrap();
    Ipv6Addr::from(a)
}

/// Reads the rows of an `*_OWNER_PID` table: `kind` picks the layout.
pub fn parse(kind: &'static str, buf: &[u8]) -> Vec<Connection> {
    if buf.len() < 4 {
        return Vec::new();
    }
    let n = u32_at(buf, 0) as usize;
    let (row, start) = match kind {
        "TCP" => (24, 4),
        "TCPv6" => (56, 4),
        "UDP" => (12, 4),
        _ => (28, 4), // UDPv6
    };
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let o = start + i * row;
        if o + row > buf.len() {
            break;
        }
        let r = &buf[o..o + row];
        let c = match kind {
            "TCP" => {
                let state = u32_at(r, 0);
                let local = Ipv4Addr::from(u32_at(r, 4).to_ne_bytes());
                let remote = Ipv4Addr::from(u32_at(r, 12).to_ne_bytes());
                Connection {
                    protocol: "TCP",
                    local: format!("{local}:{}", port(u32_at(r, 8))),
                    remote: if state == 2 { String::new() } else { format!("{remote}:{}", port(u32_at(r, 16))) },
                    state: tcp_state(state),
                    pid: u32_at(r, 20),
                }
            }
            "TCPv6" => {
                let state = u32_at(r, 48);
                Connection {
                    protocol: "TCPv6",
                    local: format!("[{}]:{}", v6(r, 0), port(u32_at(r, 20))),
                    remote: if state == 2 { String::new() } else { format!("[{}]:{}", v6(r, 24), port(u32_at(r, 44))) },
                    state: tcp_state(state),
                    pid: u32_at(r, 52),
                }
            }
            "UDP" => Connection {
                protocol: "UDP",
                local: format!("{}:{}", Ipv4Addr::from(u32_at(r, 0).to_ne_bytes()), port(u32_at(r, 4))),
                remote: String::new(),
                state: "",
                pid: u32_at(r, 8),
            },
            _ => Connection {
                protocol: "UDPv6",
                local: format!("[{}]:{}", v6(r, 0), port(u32_at(r, 20))),
                remote: String::new(),
                state: "",
                pid: u32_at(r, 24),
            },
        };
        out.push(c);
    }
    out
}

#[cfg(windows)]
fn table(kind: &'static str) -> Vec<u8> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, GetExtendedUdpTable};
    let (af, tcp) = match kind {
        "TCP" => (2u32, true),
        "TCPv6" => (23, true),
        "UDP" => (2, false),
        _ => (23, false),
    };
    let mut size = 64 * 1024u32;
    for _ in 0..4 {
        let mut buf = vec![0u8; size as usize];
        let r = unsafe {
            if tcp {
                GetExtendedTcpTable(buf.as_mut_ptr() as *mut _, &mut size, 1, af, 5, 0) // TCP_TABLE_OWNER_PID_ALL
            } else {
                GetExtendedUdpTable(buf.as_mut_ptr() as *mut _, &mut size, 1, af, 1, 0) // UDP_TABLE_OWNER_PID
            }
        };
        if r == 0 {
            buf.truncate(size as usize);
            return buf;
        }
        if r != 122 {
            break; // Anything but "buffer too small".
        }
    }
    Vec::new()
}

#[cfg(not(windows))]
fn table(_: &'static str) -> Vec<u8> {
    Vec::new()
}

/// Every connection, or only those of `pid`.
pub fn list(pid: Option<u32>) -> Vec<Connection> {
    let mut out = Vec::new();
    for kind in ["TCP", "TCPv6", "UDP", "UDPv6"] {
        out.extend(parse(kind, &table(kind)).into_iter().filter(|c| pid.is_none_or(|p| c.pid == p)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_tcp_row() {
        let mut b = 1u32.to_le_bytes().to_vec();
        b.extend_from_slice(&5u32.to_le_bytes());
        b.extend_from_slice(&u32::from_ne_bytes([127, 0, 0, 1]).to_le_bytes());
        b.extend_from_slice(&(u16::to_be(8080) as u32).to_le_bytes());
        b.extend_from_slice(&u32::from_ne_bytes([10, 0, 0, 2]).to_le_bytes());
        b.extend_from_slice(&(u16::to_be(443) as u32).to_le_bytes());
        b.extend_from_slice(&4321u32.to_le_bytes());
        let c = parse("TCP", &b);
        assert_eq!(c, vec![Connection { protocol: "TCP", local: "127.0.0.1:8080".into(), remote: "10.0.0.2:443".into(), state: "Established", pid: 4321 }]);
    }

    #[test]
    fn finds_a_listening_socket_of_this_process() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let p = l.local_addr().unwrap().port();
        let mine = list(Some(std::process::id()));
        assert!(mine.iter().any(|c| c.protocol == "TCP" && c.state == "Listening" && c.local == format!("127.0.0.1:{p}")), "{mine:?}");
    }
}
