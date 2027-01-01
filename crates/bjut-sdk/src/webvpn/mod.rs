//! Interactive WebVPN sign-in. The host owns the browser and any durable storage.
use crate::{
    Error, Result, Value,
    transport::{
        self, Channel, Gateway,
        campus::{self, Service},
    },
};
use reqwest::{Request, cookie::Jar, header};
use std::{collections::BTreeMap, sync::Arc};
use url::Url;
use zeroize::Zeroizing;
pub const GATEWAY: &str = "https://webvpn.bjut.edu.cn";
pub const COOKIE: &str = "wengine_vpn_ticketwebvpn_bjut_edu_cn";
// Fixed BJUT service links. No user-supplied origin or general-purpose proxy.
const SERVICES: [(&str, &str); 5] = [
    (
        campus::SCHOOL,
        "/https/77726476706e69737468656265737421fae046903f242652741d9de29d51367becd8",
    ),
    (
        campus::BILLING,
        "/https/77726476706e69737468656265737421faf152992b362652741d9de29d51367b6c5c",
    ),
    (
        campus::CAS,
        "/https/77726476706e69737468656265737421f3f652d2253a7d44300d8db9d6562d",
    ),
    (
        campus::MY,
        "/https/77726476706e69737468656265737421fdee0f9e2d257c1e7b0c9ce29b5b",
    ),
    (
        campus::MAIL,
        "/https/77726476706e69737468656265737421fdf64890693262456a468ca88d1b203b",
    ),
];
fn expired() -> Error {
    Error::new(401, "WEBVPN_EXPIRED", "WebVPN 已过期，请重新登录")
}
fn unavailable() -> Error {
    Error::new(502, "WEBVPN_OFFLINE", "暂时无法连接 WebVPN")
}
pub fn gateway_url(url: &Url) -> Result<Url> {
    let (_, prefix) = SERVICES
        .iter()
        .find(|(site, _)| *site == url.origin().ascii_serialization())
        .ok_or_else(Error::remote)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Error::remote());
    }
    let mut next = Url::parse(GATEWAY)?;
    next.set_path(&format!("{prefix}{}", url.path()));
    next.set_query(url.query());
    next.set_fragment(url.fragment());
    Ok(next)
}
pub fn logical(url: &Url) -> Result<Url> {
    if url.origin().ascii_serialization() != GATEWAY
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(Error::remote());
    }
    for (origin, prefix) in SERVICES {
        if let Some(path) = url
            .path()
            .strip_prefix(prefix)
            .filter(|path| path.starts_with('/'))
        {
            let mut target = Url::parse(origin)?;
            target.set_path(path);
            target.set_query(url.query());
            target.set_fragment(url.fragment());
            return Ok(target);
        }
    }
    Err(expired())
}

// Redirect parameters such as CAS service can themselves be gateway links.
// Only unwrap a known gateway origin. Callers validate the expected service.
pub fn service_link(raw: &str) -> Result<Url> {
    let link = Url::parse(raw)?;
    if link.origin().ascii_serialization() == GATEWAY {
        logical(&link)
    } else {
        Ok(link)
    }
}

fn redirect(original: &Url, wire: &Url, location: &str) -> Result<Url> {
    let resolved = wire.join(location)?;
    let path = resolved.path();
    if resolved.origin().ascii_serialization() == GATEWAY {
        if path.starts_with("/https/") {
            return logical(&resolved);
        }
        if matches!(
            path.trim_end_matches('/'),
            "" | "/login" | "/fingerprint" | "/set-fingerprint" | "/token-login" | "/portal"
        ) {
            return Err(expired());
        }
        // Some applications return a root-relative local path without the prefix.
        if location.starts_with('/') && !location.starts_with("//") {
            let local = original.join(location)?;
            if local.origin() == original.origin()
                && local.username().is_empty()
                && local.password().is_none()
            {
                return Ok(local);
            }
        }
        return Err(expired());
    }
    // Absolute application redirects still pass through route() on the next hop.
    gateway_url(&resolved)?;
    Ok(resolved)
}

struct Codec;
impl Gateway for Codec {
    fn logical_url(&self, raw: &str) -> Result<Url> {
        service_link(raw)
    }
    fn url(&self, url: &Url) -> Result<Url> {
        gateway_url(url)
    }
    fn unavailable(&self) -> Error {
        unavailable()
    }
    fn redirect(&self, original: &Url, wire: &Url, location: &str) -> Result<Url> {
        redirect(original, wire, location)
    }
    fn normalize(&self, text: String) -> String {
        // Preserve the original service boundary for form validation.
        re!(r#"(?m)(^|[\s'"=(])(?:https://webvpn\.bjut\.edu\.cn)?(/https/[0-9a-f]+)/"#)
            .replace_all(&text, |m: &regex::Captures<'_>| {
                SERVICES
                    .iter()
                    .find(|(_, prefix)| *prefix == &m[2])
                    .map_or_else(|| m[0].to_string(), |(host, _)| format!("{}{host}/", &m[1]))
            })
            .into_owned()
    }
    fn route(&self, req: &mut Request) -> Result<()> {
        {
            *req.url_mut() = gateway_url(req.url())?;
            if let Some(referer) = req.headers().get(header::REFERER) {
                let url = Url::parse(referer.to_str().map_err(|_| Error::remote())?)?;
                req.headers_mut().insert(
                    header::REFERER,
                    gateway_url(&url)?
                        .as_str()
                        .parse()
                        .map_err(|_| Error::remote())?,
                );
            }
            if req.headers().contains_key(header::ORIGIN) {
                req.headers_mut()
                    .insert(header::ORIGIN, header::HeaderValue::from_static(GATEWAY));
            }
        }
        Ok(())
    }
}
/// The browser must start at this origin and return its secure ticket privately.
pub struct Login {
    pub origin: &'static str,
    pub cookie_name: &'static str,
}

#[derive(Clone, Copy, Default)]
pub struct WebVpn;
impl WebVpn {
    pub fn begin(self) -> Login {
        Login {
            origin: GATEWAY,
            cookie_name: COOKIE,
        }
    }
    /// Check the ticket and its owner against the identity endpoint before use.
    pub async fn finish(self, name: &str, ticket: &str) -> Result<Session> {
        let session = Session {
            owner: name.to_owned(),
            ticket: Arc::new(Zeroizing::new(ticket.to_owned())),
        };
        let inner = session.http(10)?;
        let reply = inner
            .get(format!("{GATEWAY}/user/info"))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if reply.status().is_server_error() {
            return Err(unavailable());
        }
        if !reply.status().is_success() {
            return Err(expired());
        }
        let info: Value = transport::bounded(reply, 1024 * 1024)
            .await?
            .json()
            .await
            .map_err(|_| expired())?;
        validate_owner(name, &info)?;
        Ok(session)
    }
}

fn validate_owner(name: &str, info: &Value) -> Result<()> {
    let Some(owner) = info["username"].as_str().filter(|id| !id.is_empty()) else {
        return Err(expired());
    };
    if name != owner {
        return Err(Error::new(
            403,
            "WEBVPN_ACCOUNT",
            "WebVPN 登录账号与教务账号不一致",
        ));
    }
    Ok(())
}

/// Kept in memory. Each service receives a fresh cookie jar containing only
/// the verified gateway cookie, even when a session is cloned.
#[derive(Clone)]
pub struct Session {
    owner: String,
    ticket: Arc<Zeroizing<String>>,
}
impl Session {
    pub fn owner(&self) -> &str {
        &self.owner
    }
    pub(crate) fn channel(&self, seconds: u64) -> Result<Channel> {
        Ok(Channel::gateway(self.http(seconds)?, Codec))
    }
    fn http(&self, seconds: u64) -> Result<reqwest::Client> {
        let ticket = self.ticket.as_str();
        if !(8..=4096).contains(&ticket.len())
            || !ticket
                .bytes()
                .all(|b| b.is_ascii_graphic() && !matches!(b, b';' | b',' | b'"' | b'\\'))
        {
            return Err(expired());
        }
        let jar = Arc::new(Jar::default());
        jar.add_cookie_str(
            &format!("{COOKIE}={ticket}; Path=/; Secure; HttpOnly"),
            &Url::parse(GATEWAY)?,
        );
        Ok(transport::client(seconds)?.cookie_provider(jar).build()?)
    }
}

/// Logical origin to gateway URL, only for services that could not be reached directly.
pub fn fallback_links(
    paths: impl IntoIterator<Item = (Service, bool)>,
) -> Result<BTreeMap<&'static str, String>> {
    let mut links = BTreeMap::new();
    for (service, reachable) in paths {
        if !reachable {
            for &origin in service.origins() {
                links.insert(origin, gateway_url(&Url::parse(origin)?)?.to_string());
            }
        }
    }
    Ok(links)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[tokio::test]
    async fn rejects_invalid_tickets_before_using_the_network() {
        for raw in ["", "a;test=other", "abcdefgh\r\n", &"a".repeat(4097)] {
            assert_eq!(
                WebVpn.finish("owner", raw).await.err().unwrap().code,
                "WEBVPN_EXPIRED"
            );
        }
        assert_eq!(
            validate_owner("owner", &json!({})).unwrap_err().code,
            "WEBVPN_EXPIRED"
        );
        assert_eq!(
            validate_owner("owner", &json!({"username":"other"}))
                .unwrap_err()
                .code,
            "WEBVPN_ACCOUNT"
        );
        validate_owner("owner", &json!({"username":"owner"})).unwrap();
    }
    #[test]
    fn a_mixed_network_only_rewrites_unreachable_services() {
        let links = fallback_links([
            (Service::School, false),
            (Service::Billing, false),
            (Service::My, true),
            (Service::Mail, true),
        ])
        .unwrap();
        assert_eq!(links.len(), 2);
        for origin in [campus::SCHOOL, campus::BILLING] {
            let gateway = Url::parse(&links[origin]).unwrap();
            assert_eq!(gateway.origin().ascii_serialization(), GATEWAY);
            assert_eq!(
                logical(&gateway).unwrap().origin().ascii_serialization(),
                origin
            );
        }
        let my = fallback_links([(Service::My, false)]).unwrap();
        assert!(my.contains_key(campus::MY) && my.contains_key(campus::CAS));
        assert!(fallback_links([(Service::My, true)]).unwrap().is_empty());
    }

    #[test]
    fn every_supported_school_site_has_exactly_one_route() {
        let mut direct: Vec<_> = Service::ALL
            .into_iter()
            .flat_map(|service| service.origins().iter().copied())
            .collect();
        let mut gateways: Vec<_> = SERVICES.iter().map(|site| site.0).collect();
        direct.sort_unstable();
        gateways.sort_unstable();
        assert_eq!(direct, gateways);
        direct.dedup();
        assert_eq!(direct.len(), SERVICES.len());
    }
    #[test]
    fn gateway_forms_keep_distinct_origins() {
        let client = Channel::gateway(reqwest::Client::new(), Codec);
        let (academic, a) = SERVICES[0];
        let (billing, b) = SERVICES[1];
        let html = format!("<form action='{a}/foo'><a href=\"{GATEWAY}{b}/bar\">");
        assert_eq!(
            client.normalize(html),
            format!("<form action='{academic}/foo'><a href=\"{billing}/bar\">")
        );
        let unrelated = format!("https://unrelated.invalid{a}/foo");
        assert_eq!(client.normalize(unrelated.clone()), unrelated);
    }
    #[test]
    fn campus_requests_use_the_gateway_before_any_io() {
        let inner = reqwest::Client::new();
        let via = Channel::gateway(inner.clone(), Codec);
        let direct = Channel::from(inner);
        for (host, prefix) in SERVICES {
            let page = Url::parse(&format!("{host}/path?id=2&x=%2F")).unwrap();
            let mut request = direct
                .post(page.clone())
                .header("origin", host)
                .header("referer", format!("{host}/list?day=1"))
                .body("sample")
                .build()
                .unwrap();
            direct.route(&mut request).unwrap();
            assert_eq!(request.url(), &page);
            via.route(&mut request).unwrap();
            assert_eq!(
                request.url().as_str(),
                format!("{GATEWAY}{prefix}/path?id=2&x=%2F")
            );
            assert_eq!(request.headers()["origin"], GATEWAY);
            assert_eq!(
                request.headers()["referer"],
                format!("{GATEWAY}{prefix}/list?day=1")
            );
            assert_eq!(request.body().unwrap().as_bytes().unwrap(), b"sample");
            assert_eq!(via.public_link(page).unwrap(), *request.url());
        }
    }

    #[test]
    fn expired_or_untrusted_redirects_never_become_service_requests() {
        let (host, prefix) = SERVICES[0];
        let original = Url::parse(&format!("{host}/path/read")).unwrap();
        let wire = gateway_url(&original).unwrap();
        for loc in [
            "/login?again=1",
            "/fingerprint",
            "/set-fingerprint",
            "/token-login",
            "/portal/",
            "/",
        ] {
            assert_eq!(
                redirect(&original, &wire, loc).unwrap_err().code,
                "WEBVPN_EXPIRED"
            );
        }
        for loc in [
            "//evil.invalid/",
            "https://my.bjut.edu.cn.evil.invalid/",
            "/https/no-such-site/",
        ] {
            assert!(redirect(&original, &wire, loc).is_err());
        }
        for loc in [
            "/path/item?a=1",
            "item?a=1",
            &format!("{prefix}/path/item?a=1"),
            &format!("{host}/path/item?a=1"),
        ] {
            assert_eq!(
                redirect(&original, &wire, loc).unwrap(),
                original.join("item?a=1").unwrap()
            );
        }
    }

    #[test]
    fn known_routes_preserve_queries_and_reject_other_origins() {
        for (host, _) in SERVICES {
            let target = Url::parse(&format!("{host}/path/%E7%A9%BA?page=1&x=%2F")).unwrap();
            assert_eq!(logical(&gateway_url(&target).unwrap()).unwrap(), target)
        }
        for address in [
            "https://my.bjut.edu.cn.evil.invalid/",
            "http://jwglxt.bjut.edu.cn/",
            "https://me@my.bjut.edu.cn/",
            "https://my.bjut.edu.cn:8080/",
        ] {
            assert!(gateway_url(&Url::parse(address).unwrap()).is_err());
        }
        assert!(logical(&Url::parse("https://webvpn.bjut.edu.cn/login").unwrap()).is_err());
    }
}
