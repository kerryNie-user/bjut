mod connection;
mod routing;
use crate::transport::campus::{self, Service};
pub mod window;
use crate::{
    App, Error, Result, Value,
    error::Input,
    json,
    platform::{self, Vault},
    transport,
};
use axum::{Json, Router, extract::State, routing::post};
pub use connection::{Connection, start};
use reqwest::{Request, RequestBuilder, Response, cookie::Jar, header};
use std::{process::Stdio, sync::Arc, time::Duration};
use tokio::io::AsyncWriteExt;
use url::Url;
use zeroize::Zeroizing;

const GATEWAY: &str = "https://webvpn.bjut.edu.cn";
const COOKIE: &str = "wengine_vpn_ticketwebvpn_bjut_edu_cn";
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
static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/webvpn/status", post(status))
        .route("/api/webvpn/links", post(links))
        .route("/api/webvpn/switch", post(connection::switch))
        .route("/api/webvpn/connect", post(connect))
        .route("/api/webvpn/disconnect", post(disconnect))
}
async fn links(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    Ok(Json(routing::links(&s).await?))
}

fn direct_error(error: Error) -> Error {
    if !matches!(error.code, "JWGL_TIMEOUT" | "REMOTE_REQUEST_FAILED") {
        return error;
    }
    Error::new(
        401,
        "WEBVPN_REQUIRED",
        "校内服务无法直连，请在网络页登录 WebVPN",
    )
}
fn expired() -> Error {
    Error::new(401, "WEBVPN_EXPIRED", "WebVPN 已过期，请在网络页重新登录")
}
fn unavailable() -> Error {
    Error::new(502, "WEBVPN_OFFLINE", "暂时无法连接 WebVPN")
}
fn login_name(current: String, v: &Value) -> Result<String> {
    if *v == json!({}) && !current.is_empty() {
        return Ok(current);
    }
    if let Some(id) = v["username"].as_str()
        && *v == json!({"username":id})
        && re!(r"^[a-zA-Z0-9@._-]{1,80}$").is_match(id)
        && (current.is_empty() || current == id)
    {
        return Ok(id.to_owned());
    }
    Err(Error::invalid("请先填写本机教务账号"))
}

async fn status(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    let state = connection::check(&s).await?;
    Ok(Json(json!({"state":state})))
}
async fn connect(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let previous = s.db.username()?;
    let id = login_name(previous.clone(), &v)?;
    let _guard = LOGIN
        .try_lock()
        .map_err(|_| Error::conflict("WebVPN 登录窗口已打开"))?;
    let mut process = platform::command(
        std::env::current_exe()?
            .to_str()
            .ok_or_else(Error::internal)?,
    )
    .arg("--webvpn-login")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .spawn()?;
    process
        .stdin
        .take()
        .ok_or_else(Error::internal)?
        .write_all(b"BJUTVPN1")
        .await?;
    let out = tokio::time::timeout(Duration::from_secs(310), process.wait_with_output())
        .await
        .map_err(|_| expired())??;
    let bytes = Zeroizing::new(out.stdout);
    if !out.status.success() || bytes.is_empty() {
        return Err(Error::invalid("未完成 WebVPN 登录"));
    }
    let secret = std::str::from_utf8(&bytes).map_err(|_| expired())?;
    Client::verified(&id, secret, 10).await?;
    let _lock = s.account.lock().await;
    if s.db.username()? != previous {
        return Err(Error::missing());
    }
    Vault::WebVpn.save(&id, secret).await?;
    connection::set_mode(&s, &id, connection::Status::Connected).await?;
    if !previous.is_empty() {
        crate::scheduler::retry_campus(&s)?;
    }
    Ok(Json(json!({"state":"connected"})))
}
async fn disconnect(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let _guard = LOGIN
        .try_lock()
        .map_err(|_| Error::conflict("请先关闭 WebVPN 登录窗口"))?;
    let _lock = s.account.lock().await;
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    let id = login_name(s.db.username()?, &v)?;
    if Vault::WebVpn.has(&id).await? {
        Vault::WebVpn.delete(&id).await?;
    }
    connection::set_mode(&s, &id, connection::Status::Idle).await?;
    Ok(Json(json!({"state":"idle"})))
}

fn gateway_url(url: &Url) -> Result<Url> {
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
fn logical(url: &Url) -> Result<Url> {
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
pub(crate) fn service_link(raw: &str) -> Result<Url> {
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

#[derive(Clone)]
enum Mode {
    Default,
    Physical(Arc<transport::Physical>),
    Gateway,
}
#[derive(Clone)]
pub struct Client {
    inner: reqwest::Client,
    mode: Mode,
}
impl From<reqwest::Client> for Client {
    fn from(inner: reqwest::Client) -> Self {
        Self {
            inner,
            mode: Mode::Default,
        }
    }
}
impl Client {
    pub fn get(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.inner.get(url)
    }
    pub fn post(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.inner.post(url)
    }
    pub fn via_vpn(&self) -> bool {
        matches!(self.mode, Mode::Gateway)
    }

    fn physical(route: transport::Route, seconds: u64) -> Result<Self> {
        // The inner client only serializes requests. execute() owns dispatch.
        Ok(Self {
            inner: transport::client(seconds)?.no_proxy().build()?,
            mode: Mode::Physical(Arc::new(transport::Physical::new(route, seconds)?)),
        })
    }

    pub fn for_cas(&self) -> Result<Self> {
        match &self.mode {
            Mode::Physical(client) => Ok(Self {
                inner: self.inner.clone(),
                mode: Mode::Physical(Arc::new(client.separate_session(10)?)),
            }),
            Mode::Gateway => Ok(self.clone()),
            Mode::Default => Err(Error::remote()),
        }
    }
    async fn via(name: &str, seconds: u64) -> Result<Self> {
        Self::verified(name, &Vault::WebVpn.read(name).await?, seconds).await
    }

    async fn select(app: &App, owner: &str, service: Service, seconds: u64) -> Result<Self> {
        let revision = routing::revision(app);
        let client = match routing::choose(app, owner, service).await? {
            routing::Path::Physical(route) => Self::physical(route, seconds)?,
            routing::Path::Gateway => Self::via(owner, seconds).await?,
        };
        if routing::revision(app) != revision {
            return Err(campus::changed());
        }
        Ok(client)
    }

    pub async fn campus(app: &App, service: Service, seconds: u64) -> Result<Self> {
        let owner = app.db.username()?;
        let client = Self::select(app, &owner, service, seconds).await?;
        if owner != app.db.username()? {
            return Err(Error::missing());
        }
        Ok(client)
    }

    pub async fn academic(app: &App, name: &str, base: &Url) -> Result<Self> {
        if base.origin().ascii_serialization() == campus::SCHOOL {
            return Self::select(app, name, Service::School, 20).await;
        }
        if base.host_str().is_some_and(|h| h.ends_with(".bjut.edu.cn")) {
            let rev = routing::revision(app);
            let route = app.campus_routes.custom(base, rev).await?;
            if rev != routing::revision(app) {
                return Err(campus::changed());
            }
            return Self::physical(route, 20);
        }
        Ok(transport::client(20)?.cookie_store(true).build()?.into())
    }

    pub fn opening_error(&self, error: Error) -> Error {
        if self.via_vpn() {
            error
        } else {
            direct_error(error)
        }
    }
    async fn verified(name: &str, ticket: &str, seconds: u64) -> Result<Self> {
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
        let inner = transport::client(seconds)?.cookie_provider(jar).build()?;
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
        let info: Value = reply.json().await.map_err(|_| expired())?;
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
        Ok(Self {
            inner,
            mode: Mode::Gateway,
        })
    }
    pub fn public_link(&self, url: Url) -> Result<Url> {
        if self.via_vpn() {
            gateway_url(&url)
        } else {
            Ok(url)
        }
    }
    pub fn normalize(&self, text: String) -> String {
        if !self.via_vpn() {
            return text;
        }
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
    pub async fn send(&self, b: RequestBuilder) -> Result<Response> {
        self.execute(b.build()?).await
    }
    fn route(&self, req: &mut Request) -> Result<()> {
        if self.via_vpn() {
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

    pub async fn execute(&self, mut req: Request) -> Result<Response> {
        if let Mode::Physical(client) = &self.mode {
            return client.execute(req).await;
        }
        let original = req.url().clone();
        self.route(&mut req)?;
        let mut response = self.inner.execute(req).await.map_err(|e| {
            if self.via_vpn() {
                unavailable()
            } else if e.is_timeout() {
                Error::new(502, "JWGL_TIMEOUT", "教务暂时无法连接")
            } else {
                Error::remote()
            }
        })?;
        if self.via_vpn()
            && let Some(h) = response.headers().get(header::LOCATION)
        {
            let loc = h.to_str().map_err(|_| Error::remote())?;
            let target = redirect(&original, response.url(), loc)?;
            response.headers_mut().insert(
                header::LOCATION,
                target.as_str().parse().map_err(|_| Error::remote())?,
            );
        }
        Ok(response)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_run_cannot_replace_an_existing_owner() {
        assert_eq!(
            login_name(String::new(), &json!({"username":"abc"})).unwrap(),
            "abc"
        );
        assert_eq!(login_name("abc".into(), &json!({})).unwrap(), "abc");
        for v in [
            json!({"username":"xyz"}),
            json!({"username":"abc","x":1}),
            json!({"username":"a\nb"}),
        ] {
            assert!(login_name("abc".into(), &v).is_err());
        }
        assert!(login_name(String::new(), &json!({})).is_err());
    }
    #[test]
    fn gateway_forms_keep_distinct_origins() {
        let client = Client {
            inner: reqwest::Client::new(),
            mode: Mode::Gateway,
        };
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
        let via = Client {
            inner: inner.clone(),
            mode: Mode::Gateway,
        };
        let direct = Client {
            inner,
            mode: Mode::Default,
        };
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
