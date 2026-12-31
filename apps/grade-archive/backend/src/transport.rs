mod binding;
pub mod campus;
mod dns;
mod http;

use crate::{Error, Result, Value};
pub use binding::Interface;
pub use http::{Physical, Route, portal};
use reqwest::{Client, ClientBuilder, redirect::Policy};
use scraper::{ElementRef, Html, Selector};
use std::time::Duration;

const ROOT: &[u8] = include_bytes!("../../certificates/globalsign-rsa-ov-ssl-ca-2018.pem");
const USER_AGENT: &str = concat!("Mozilla/5.0 GradeArchive/", env!("CARGO_PKG_VERSION"));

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
    let cert = reqwest::Certificate::from_pem(ROOT)?;
    Ok(Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(secs))
        .add_root_certificate(cert)
        .user_agent(USER_AGENT))
}
