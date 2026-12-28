pub use crate::platform::interface;
use crate::{Error, Result, Value};
use dns_parser::{Builder, Packet, QueryClass, QueryType, RData};
use reqwest::{Client, ClientBuilder, redirect::Policy};
use scraper::{ElementRef, Html, Selector};
use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::{net::UdpSocket, time::timeout};
use url::Url;

pub fn selector(select: &str) -> Selector {
    Selector::parse(select).expect("static selector")
}
pub fn attr<'a>(html: &'a Html, select: &str, name: &str) -> Option<&'a str> {
    html.select(&selector(select)).next()?.value().attr(name)
}
pub fn text(el: ElementRef<'_>) -> String {
    el.text().collect::<String>().trim().to_string()
}
pub fn string(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
pub fn number(v: &Value) -> Result<usize> {
    string(v).parse::<usize>().map_err(|_| Error::parse())
}
pub fn client(secs: u64) -> Result<ClientBuilder> {
    let cert = reqwest::Certificate::from_pem(include_bytes!(
        "../../certificates/globalsign-rsa-ov-ssl-ca-2018.pem"
    ))?;
    Ok(Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(secs))
        .add_root_certificate(cert)
        .user_agent(concat!(
            "Mozilla/5.0 GradeArchive/",
            env!("CARGO_PKG_VERSION")
        )))
}
// Bind DNS and the subsequent HTTPS socket to the same physical interface.
// Keep the original URL for certificate verification and the Host header.
async fn lookup(host: &str, local: Ipv4Addr, server: Ipv4Addr) -> Result<Ipv4Addr> {
    if host.len() > 253
        || host
            .split('.')
            .any(|label| label.is_empty() || label.len() >= 63)
    {
        return Err(Error::remote());
    }
    let id = rand::random();
    let mut query = Builder::new_query(id, true);
    query.add_question(host, false, QueryType::A, QueryClass::IN);
    let packet = query.build().map_err(|_| Error::remote())?;
    let socket = UdpSocket::bind((local, 0)).await?;
    socket.connect((server, 53)).await?;
    socket.send(&packet).await?;
    let mut raw = [0; 4096];
    let len = socket.recv(&mut raw).await?;
    let reply = Packet::parse(&raw[..len]).map_err(|_| Error::remote())?;
    if reply.header.id != id
        || reply.header.query
        || reply.questions.len() != 1
        || !reply.questions[0]
            .qname
            .to_string()
            .eq_ignore_ascii_case(host)
    {
        return Err(Error::remote());
    }
    reply
        .answers
        .into_iter()
        .find_map(|record| match record.data {
            RData::A(a) => Some(a.0),
            _ => None,
        })
        .ok_or_else(Error::remote)
}
pub async fn direct(builder: ClientBuilder, target: &Url, wifi: bool) -> Result<ClientBuilder> {
    let Some(host) = target.host_str() else {
        return Err(Error::remote());
    };
    let (local, servers) = interface(wifi).await.map_err(|_| Error::remote())?;
    let builder = builder
        .no_proxy()
        .local_address(std::net::IpAddr::V4(local));
    if host.parse::<Ipv4Addr>().is_ok() {
        return Ok(builder);
    }
    let mut dns_error = false;
    for server in servers
        .iter()
        .cycle()
        .take(if wifi { servers.len().min(2) } else { 2 })
    {
        let deadline = Duration::from_millis(if wifi { 1500 } else { 3000 });
        match timeout(deadline, lookup(host, local, *server)).await {
            Ok(Ok(addr)) => return Ok(builder.resolve(host, SocketAddr::new(addr.into(), 0))),
            Err(_) => dns_error = true,
            Ok(Err(e)) if e.code == "REMOTE_REQUEST_FAILED" => dns_error = true,
            _ => (),
        }
    }
    if wifi && (dns_error || servers.is_empty()) {
        return Err(Error::new(502, "dns_failed", "无法解析校园网认证域名"));
    }
    Err(Error::remote())
}

pub async fn academic(base: &Url) -> Result<Client> {
    let mut builder = client(20)?.cookie_store(true);
    if base.host_str().is_some_and(|h| h.ends_with(".bjut.edu.cn")) {
        builder = direct(builder, base, false).await?;
    }
    Ok(builder.build()?)
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires campus Wi-Fi, no credentials"]
async fn public_login_page() {
    let base = Url::parse("https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html").unwrap();
    let client = academic(&base).await.expect("physical route");
    let r = client.get(base).send().await.expect("login page");
    assert!(r.status().is_success(), "HTTP {}", r.status());
    let source = r.text().await.unwrap();
    assert!(source.contains("yhm"));
}
