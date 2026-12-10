//! Minimal RFC 1035 DNS client (SRV & MX) using the system resolver from
//! `/etc/resolv.conf`. Zero external DNS crate, zero third-party DoH server:
//! queries stay strictly on the host's configured resolver.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use tokio::net::UdpSocket;
use tokio::time::timeout;

const DNS_TIMEOUT: Duration = Duration::from_secs(2);
const QTYPE_MX: u16 = 15;
const QTYPE_SRV: u16 = 33;
const QCLASS_IN: u16 = 1;
const MAX_POINTER_JUMPS: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SrvRecord {
    pub priority: u16,
    pub weight: u16,
    pub port: u16,
    pub target: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MxRecord {
    pub priority: u16,
    pub host: String,
}

/// Queries RFC 6186 SRV records for `name` (e.g. `_imaps._tcp.example.com`).
/// Returns records sorted by `(priority, descending weight)`. Null targets (`.`)
/// are omitted per RFC 6186 §3.4.
pub async fn lookup_srv(name: &str) -> Vec<SrvRecord> {
    let Some(packet) = query_system(name, QTYPE_SRV).await else {
        return Vec::new();
    };
    parse_srv_response(&packet)
}

/// Queries MX records for `domain`, sorted by ascending priority.
pub async fn lookup_mx(domain: &str) -> Vec<MxRecord> {
    let Some(packet) = query_system(domain, QTYPE_MX).await else {
        return Vec::new();
    };
    parse_mx_response(&packet)
}

async fn query_system(name: &str, qtype: u16) -> Option<Vec<u8>> {
    let servers = system_nameservers();
    if servers.is_empty() {
        return None;
    }
    let txid: u16 = rand::random();
    let query = build_query(txid, name, qtype)?;
    for server in servers.into_iter().take(2) {
        if let Some(reply) = send_udp(server, txid, &query).await {
            return Some(reply);
        }
    }
    None
}

async fn send_udp(server: SocketAddr, expected_txid: u16, query: &[u8]) -> Option<Vec<u8>> {
    let bind_addr: SocketAddr = match server {
        SocketAddr::V4(_) => SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
        SocketAddr::V6(_) => SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0),
    };
    let attempt = async {
        let socket = UdpSocket::bind(bind_addr).await.ok()?;
        socket.connect(server).await.ok()?;
        socket.send(query).await.ok()?;
        let mut buf = vec![0u8; 4096];
        let n = socket.recv(&mut buf).await.ok()?;
        buf.truncate(n);
        if buf.len() < 12 || u16::from_be_bytes([buf[0], buf[1]]) != expected_txid {
            return None;
        }
        // RCODE must be 0 (NOERROR)
        if (buf[3] & 0x0f) != 0 {
            return None;
        }
        Some(buf)
    };
    timeout(DNS_TIMEOUT, attempt).await.ok().flatten()
}

fn system_nameservers() -> Vec<SocketAddr> {
    let Ok(contents) = std::fs::read_to_string("/etc/resolv.conf") else {
        return Vec::new();
    };
    parse_resolv_conf(&contents)
}

fn parse_resolv_conf(contents: &str) -> Vec<SocketAddr> {
    let mut out = Vec::new();
    for raw in contents.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        let mut parts = line.split_whitespace();
        if parts.next() != Some("nameserver") {
            continue;
        }
        if let Some(addr_str) = parts.next() {
            // Strip IPv6 zone identifier if any (e.g. fe80::1%eth0)
            let clean = addr_str.split('%').next().unwrap_or(addr_str);
            if let Ok(ip) = clean.parse::<IpAddr>() {
                out.push(SocketAddr::new(ip, 53));
            }
        }
    }
    out
}

pub fn build_query(txid: u16, name: &str, qtype: u16) -> Option<Vec<u8>> {
    let mut buf = Vec::with_capacity(64);
    buf.extend_from_slice(&txid.to_be_bytes());
    // Flags: standard query, RD=1 (0x0100)
    buf.extend_from_slice(&0x0100u16.to_be_bytes());
    buf.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT = 1
    buf.extend_from_slice(&0u16.to_be_bytes()); // ANCOUNT = 0
    buf.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT = 0
    buf.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT = 0

    let trimmed = name.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        return None;
    }
    for label in trimmed.split('.') {
        let bytes = label.as_bytes();
        if bytes.is_empty() || bytes.len() > 63 {
            return None;
        }
        buf.push(bytes.len() as u8);
        buf.extend_from_slice(bytes);
    }
    buf.push(0); // Root label
    buf.extend_from_slice(&qtype.to_be_bytes());
    buf.extend_from_slice(&QCLASS_IN.to_be_bytes());
    Some(buf)
}

fn skip_questions(packet: &[u8]) -> Option<(usize, u16)> {
    if packet.len() < 12 {
        return None;
    }
    let qdcount = u16::from_be_bytes([packet[4], packet[5]]);
    let ancount = u16::from_be_bytes([packet[6], packet[7]]);
    let mut offset = 12;
    for _ in 0..qdcount {
        let (_, next) = read_name(packet, offset)?;
        offset = next.checked_add(4)?;
        if offset > packet.len() {
            return None;
        }
    }
    Some((offset, ancount))
}

fn read_name(packet: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut offset = start;
    let mut end_offset = None;
    let mut jumps = 0;

    loop {
        if offset >= packet.len() {
            return None;
        }
        let len = packet[offset];
        if len == 0 {
            if end_offset.is_none() {
                end_offset = Some(offset + 1);
            }
            break;
        }
        if (len & 0xc0) == 0xc0 {
            if offset + 1 >= packet.len() {
                return None;
            }
            if end_offset.is_none() {
                end_offset = Some(offset + 2);
            }
            jumps += 1;
            if jumps > MAX_POINTER_JUMPS {
                return None;
            }
            let ptr = (((len & 0x3f) as usize) << 8) | (packet[offset + 1] as usize);
            offset = ptr;
            continue;
        }
        if (len & 0xc0) != 0 {
            return None;
        }
        let label_len = len as usize;
        let next = offset.checked_add(1)?.checked_add(label_len)?;
        if next > packet.len() {
            return None;
        }
        let label = std::str::from_utf8(&packet[offset + 1..next]).ok()?;
        labels.push(label.to_ascii_lowercase());
        offset = next;
    }

    Some((labels.join("."), end_offset.unwrap_or(offset)))
}

pub fn parse_srv_response(packet: &[u8]) -> Vec<SrvRecord> {
    let Some((mut offset, ancount)) = skip_questions(packet) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for _ in 0..ancount {
        let Some((_, next)) = read_name(packet, offset) else {
            break;
        };
        if next + 10 > packet.len() {
            break;
        }
        let rtype = u16::from_be_bytes([packet[next], packet[next + 1]]);
        let rdlength = u16::from_be_bytes([packet[next + 8], packet[next + 9]]) as usize;
        let rdata_start = next + 10;
        let rdata_end = rdata_start.saturating_add(rdlength);
        if rdata_end > packet.len() {
            break;
        }
        if rtype == QTYPE_SRV && rdlength >= 7 {
            let priority = u16::from_be_bytes([packet[rdata_start], packet[rdata_start + 1]]);
            let weight = u16::from_be_bytes([packet[rdata_start + 2], packet[rdata_start + 3]]);
            let port = u16::from_be_bytes([packet[rdata_start + 4], packet[rdata_start + 5]]);
            if let Some((target, _)) = read_name(packet, rdata_start + 6) {
                if !target.is_empty() && port > 0 {
                    records.push(SrvRecord {
                        priority,
                        weight,
                        port,
                        target,
                    });
                }
            }
        }
        offset = rdata_end;
    }
    records.sort_by(|a, b| {
        a.priority
            .cmp(&b.priority)
            .then_with(|| b.weight.cmp(&a.weight))
    });
    records
}

pub fn parse_mx_response(packet: &[u8]) -> Vec<MxRecord> {
    let Some((mut offset, ancount)) = skip_questions(packet) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for _ in 0..ancount {
        let Some((_, next)) = read_name(packet, offset) else {
            break;
        };
        if next + 10 > packet.len() {
            break;
        }
        let rtype = u16::from_be_bytes([packet[next], packet[next + 1]]);
        let rdlength = u16::from_be_bytes([packet[next + 8], packet[next + 9]]) as usize;
        let rdata_start = next + 10;
        let rdata_end = rdata_start.saturating_add(rdlength);
        if rdata_end > packet.len() {
            break;
        }
        if rtype == QTYPE_MX && rdlength >= 3 {
            let priority = u16::from_be_bytes([packet[rdata_start], packet[rdata_start + 1]]);
            if let Some((host, _)) = read_name(packet, rdata_start + 2) {
                if !host.is_empty() {
                    records.push(MxRecord { priority, host });
                }
            }
        }
        offset = rdata_end;
    }
    records.sort_by_key(|record| record.priority);
    records
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_resolv_conf_nameservers() {
        let conf = "# comment\nsearch lanro.eu\nnameserver 127.0.0.53 # local\nnameserver 2001:4860:4860::8888\nnameserver fe80::1%eth0\n";
        let servers = parse_resolv_conf(conf);
        assert_eq!(servers.len(), 3);
        assert_eq!(servers[0].to_string(), "127.0.0.53:53");
        assert_eq!(servers[1].to_string(), "[2001:4860:4860::8888]:53");
        assert_eq!(servers[2].to_string(), "[fe80::1]:53");
    }

    #[test]
    fn builds_and_parses_srv_packet_with_compression() {
        let mut packet = build_query(0x1234, "_imaps._tcp.fieryaura.eu", QTYPE_SRV).unwrap();
        // Mark as response with 2 answers (one valid, one null target ".")
        packet[2] = 0x81;
        packet[3] = 0x80;
        packet[7] = 2;

        // Answer 1: pointer to question (0xC00C), SRV, IN, TTL=300, rdata = prio 0, weight 5, port 993, ssl0.ovh.net
        let target = b"\x04ssl0\x03ovh\x03net\x00";
        packet.extend_from_slice(&[0xc0, 0x0c]);
        packet.extend_from_slice(&QTYPE_SRV.to_be_bytes());
        packet.extend_from_slice(&QCLASS_IN.to_be_bytes());
        packet.extend_from_slice(&300u32.to_be_bytes());
        packet.extend_from_slice(&((6 + target.len()) as u16).to_be_bytes());
        packet.extend_from_slice(&0u16.to_be_bytes());
        packet.extend_from_slice(&5u16.to_be_bytes());
        packet.extend_from_slice(&993u16.to_be_bytes());
        packet.extend_from_slice(target);

        // Answer 2: RFC 6186 null target (0x00) -> must be ignored
        packet.extend_from_slice(&[0xc0, 0x0c]);
        packet.extend_from_slice(&QTYPE_SRV.to_be_bytes());
        packet.extend_from_slice(&QCLASS_IN.to_be_bytes());
        packet.extend_from_slice(&300u32.to_be_bytes());
        packet.extend_from_slice(&7u16.to_be_bytes());
        packet.extend_from_slice(&0u16.to_be_bytes());
        packet.extend_from_slice(&0u16.to_be_bytes());
        packet.extend_from_slice(&0u16.to_be_bytes());
        packet.push(0);

        let records = parse_srv_response(&packet);
        assert_eq!(
            records,
            vec![SrvRecord {
                priority: 0,
                weight: 5,
                port: 993,
                target: "ssl0.ovh.net".to_string(),
            }]
        );
    }

    #[test]
    fn parses_mx_packet_sorted_by_priority() {
        let mut packet = build_query(0xabcd, "entreprise.fr", QTYPE_MX).unwrap();
        packet[2] = 0x81;
        packet[3] = 0x80;
        packet[7] = 2;

        // MX 20 backup
        let mx2 = b"\x04mail\x06backup\x02fr\x00";
        packet.extend_from_slice(&[0xc0, 0x0c]);
        packet.extend_from_slice(&QTYPE_MX.to_be_bytes());
        packet.extend_from_slice(&QCLASS_IN.to_be_bytes());
        packet.extend_from_slice(&300u32.to_be_bytes());
        packet.extend_from_slice(&((2 + mx2.len()) as u16).to_be_bytes());
        packet.extend_from_slice(&20u16.to_be_bytes());
        packet.extend_from_slice(mx2);

        // MX 10 Microsoft 365
        let mx1 = b"\x0dentreprise-fr\x04mail\x0aprotection\x07outlook\x03com\x00";
        packet.extend_from_slice(&[0xc0, 0x0c]);
        packet.extend_from_slice(&QTYPE_MX.to_be_bytes());
        packet.extend_from_slice(&QCLASS_IN.to_be_bytes());
        packet.extend_from_slice(&300u32.to_be_bytes());
        packet.extend_from_slice(&((2 + mx1.len()) as u16).to_be_bytes());
        packet.extend_from_slice(&10u16.to_be_bytes());
        packet.extend_from_slice(mx1);

        let records = parse_mx_response(&packet);
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].priority, 10);
        assert_eq!(records[0].host, "entreprise-fr.mail.protection.outlook.com");
        assert_eq!(records[1].priority, 20);
    }
}
