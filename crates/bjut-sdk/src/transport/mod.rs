//! Bound connections, service discovery and isolated HTTP sessions.
mod binding;
mod channel;
mod connectivity;
pub(crate) use channel::Channel;
#[cfg(feature = "test-support")]
pub use channel::Fixture;
#[cfg(feature = "webvpn")]
pub(crate) use channel::{Gateway, bounded};
pub use connectivity::Connectivity;
pub(crate) use connectivity::Snapshot;
pub mod campus;
mod dns;
mod http;
pub mod system;

use crate::{Error, Result, Value};
pub use binding::Interface;
pub use http::Route;
pub(crate) use http::{Physical, portal};
use reqwest::{Client, ClientBuilder, redirect::Policy};
use scraper::{ElementRef, Html, Selector};
use std::time::Duration;

const ROOT: &[u8] = include_bytes!("../../certificates/globalsign-rsa-ov-ssl-ca-2018.pem");
const USER_AGENT: &str = concat!("Mozilla/5.0 BJUT-SDK/", env!("CARGO_PKG_VERSION"));

pub(crate) fn selector(select: &str) -> Selector {
    Selector::parse(select).expect("static selector")
}
pub(crate) fn attr<'a>(html: &'a Html, select: &str, name: &str) -> Option<&'a str> {
    html.select(&selector(select)).next()?.value().attr(name)
}
pub(crate) fn text(el: ElementRef<'_>) -> String {
    el.text().collect::<String>().trim().to_string()
}
pub(crate) fn string(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
pub(crate) fn number(v: &Value) -> Result<usize> {
    string(v).parse::<usize>().map_err(|_| Error::parse())
}
pub(crate) fn client(secs: u64) -> Result<ClientBuilder> {
    let cert = reqwest::Certificate::from_pem(ROOT)?;
    Ok(Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(secs))
        .tls_certs_merge([cert])
        .user_agent(USER_AGENT))
}
