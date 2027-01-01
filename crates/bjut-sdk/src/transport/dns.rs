//! Only use DNS servers obtained from the selected adapter. In particular,
//! never hand a campus hostname to the system resolver on a failed lookup.
use super::{Interface, binding::usable};
use dns_parser::{
    Builder, Class, Header, Opcode, Packet, QueryClass, QueryType, RData, ResponseCode,
};
use std::{
    io,
    net::{Ipv4Addr, SocketAddrV4},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn answers(bytes: &[u8], id: u16, host: &str) -> io::Result<Vec<Ipv4Addr>> {
    let reply = Packet::parse(bytes).map_err(|_| invalid())?;
    let h = reply.header;
    let [q] = reply.questions.as_slice() else {
        return Err(invalid());
    };
    if h.id != id
        || h.query
        || h.truncated
        || h.opcode != Opcode::StandardQuery
        || h.response_code != ResponseCode::NoError
        || !q.qname.to_string().eq_ignore_ascii_case(host)
        || q.qtype != QueryType::A
        || q.qclass != QueryClass::IN
    {
        return Err(invalid());
    }
    let mut name = host.to_owned();
    for _ in 0..8 {
        let mut result = Vec::new();
        let mut alias = None;
        for record in &reply.answers {
            if record.cls != Class::IN || !record.name.to_string().eq_ignore_ascii_case(&name) {
                continue;
            }
            match &record.data {
                RData::A(a) if usable(a.0) && !result.contains(&a.0) => {
                    result.push(a.0);
                    if result.len() == 4 {
                        break;
                    }
                }
                RData::CNAME(c) => alias = Some(c.0.to_string()),
                _ => {}
            }
        }
        if !result.is_empty() {
            return Ok(result);
        }
        name = alias.ok_or_else(invalid)?;
    }
    Err(invalid())
}

impl Interface {
    async fn lookup(&self, host: &str, server: SocketAddrV4) -> io::Result<Vec<Ipv4Addr>> {
        let id = rand::random();
        let mut query = Builder::new_query(id, true);
        query.add_question(host, false, QueryType::A, QueryClass::IN);
        let packet = query.build().map_err(|_| invalid())?;
        let socket = self.udp()?;
        socket.connect(server).await?;
        socket.send(&packet).await?;
        let mut raw = [0; 4096];
        let len = socket.recv(&mut raw).await?;
        let header = Header::parse(&raw[..len]).map_err(|_| invalid())?;
        if header.id != id || header.query {
            return Err(invalid());
        }
        if !header.truncated {
            return answers(&raw[..len], id, host);
        }
        // RFC 7766. Keep TCP on exactly the same interface as UDP.
        let mut stream = self.connect(server).await?;
        stream.write_u16(packet.len() as u16).await?;
        stream.write_all(&packet).await?;
        let mut buf = vec![0; stream.read_u16().await? as usize];
        stream.read_exact(&mut buf).await?;
        answers(&buf, id, host)
    }

    pub(super) async fn resolve(&self, host: &str) -> io::Result<Vec<Ipv4Addr>> {
        if let Ok(ip) = host.parse::<Ipv4Addr>() {
            return usable(ip).then_some(vec![ip]).ok_or_else(invalid);
        }
        if host.len() > 253
            || host
                .split('.')
                .any(|part| part.is_empty() || part.len() > 63)
        {
            return Err(invalid());
        }
        for ip in self.servers.iter().cycle().take(2) {
            if let Ok(Ok(addrs)) = timeout(
                Duration::from_millis(1200),
                self.lookup(host, SocketAddrV4::new(*ip, 53)),
            )
            .await
            {
                return Ok(addrs);
            }
        }
        Err(io::ErrorKind::NotFound.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HOST: &str = "campus.test";
    fn reply(query: &[u8], ip: [u8; 4]) -> Vec<u8> {
        let mut response = query.to_vec();
        response[2] = 0x81;
        response[3] = 0x80;
        response[7] = 1;
        response.extend_from_slice(&[0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4]);
        response.extend_from_slice(&ip);
        response
    }
    #[test]
    fn only_requested_a_records_are_accepted() {
        let mut q = Builder::new_query(17, true);
        q.add_question(HOST, false, QueryType::A, QueryClass::IN);
        let q = q.build().unwrap();
        let addr = [10, 1, 2, 3];
        let mut a = reply(&q, addr);
        assert_eq!(answers(&a, 17, HOST).unwrap(), [Ipv4Addr::from(addr)]);
        assert!(answers(&a, 18, HOST).is_err());
        assert!(answers(&a, 17, "another.test").is_err());
        for ip in [
            [198, 18, 0, 2],
            [198, 19, 0, 2],
            [0, 0, 0, 0],
            [127, 0, 0, 1],
            [224, 0, 0, 1],
        ] {
            assert!(answers(&reply(&q, ip), 17, HOST).is_err());
        }
        a.splice(q.len()..q.len() + 2, [5, b'o', b't', b'h', b'e', b'r', 0]);
        assert!(answers(&a, 17, HOST).is_err());
    }
    #[tokio::test]
    async fn truncated_dns_uses_tcp_on_same_interface() {
        let iface = Interface::loopback();
        let tcp = tokio::net::TcpListener::bind((iface.local, 0))
            .await
            .unwrap();
        let udp = tokio::net::UdpSocket::bind(tcp.local_addr().unwrap())
            .await
            .unwrap();
        let server = SocketAddrV4::new(iface.local, udp.local_addr().unwrap().port());
        let peer = tokio::spawn(async move {
            let mut buf = [0; 512];
            let (n, src) = udp.recv_from(&mut buf).await.unwrap();
            assert_eq!(src.ip(), Ipv4Addr::LOCALHOST);
            let mut short = buf[..n].to_vec();
            short[2] = 0x83;
            udp.send_to(&short, src).await.unwrap();
            let (mut stream, from) = tcp.accept().await.unwrap();
            assert_eq!(src.ip(), from.ip());
            let mut query = vec![0; stream.read_u16().await.unwrap() as usize];
            stream.read_exact(&mut query).await.unwrap();
            assert_eq!(query, buf[..n]);
            let a = reply(&query, [10, 0, 0, 7]);
            stream.write_u16(a.len() as u16).await.unwrap();
            stream.write_all(&a).await.unwrap();
        });
        let addrs = timeout(Duration::from_secs(2), iface.lookup(HOST, server))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(addrs, [Ipv4Addr::new(10, 0, 0, 7)]);
        peer.await.unwrap();
        assert!(iface.resolve("localhost").await.is_err());
    }
}
