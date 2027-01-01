use crate::{Error, Result, Value, html::attr};
use base64::{Engine, engine::general_purpose::STANDARD};
use cbc::cipher::{BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
use futures_util::future::BoxFuture;
use reqwest::{Client, Response};
use scraper::Html;
use std::{sync::Arc, time::Duration};
use url::Url;

const PASSPORT: &str = "https://passport2.chaoxing.com";
pub type Form = Vec<(String, String)>;

pub struct Page {
    pub(crate) html: String,
    pub(crate) url: Url,
}
impl Page {
    pub(crate) fn dom(&self) -> Html {
        Html::parse_document(&self.html)
    }
}
pub fn input<'a>(doc: &'a Html, id: &str) -> &'a str {
    attr(doc, id, "value").unwrap_or("")
}
pub fn field(url: &Url, name: &str) -> String {
    url.query_pairs()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}
pub fn set(url: &mut Url, key: &str, value: &str) {
    let old: Vec<_> = url
        .query_pairs()
        .filter(|(k, _)| k != key)
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    url.query_pairs_mut()
        .clear()
        .extend_pairs(old)
        .append_pair(key, value);
}
pub fn cdn(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("d0.cldisk.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}
fn validate(mut url: Url, download: bool) -> Result<Url> {
    if download && cdn(&url) {
        return Ok(url);
    }
    if url.scheme() == "http" {
        let _ = url.set_scheme("https");
    }
    let host = url.host_str().unwrap_or("");
    if url.scheme() != "https"
        || !(host == "chaoxing.com" || host.ends_with(".chaoxing.com"))
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(Error::invalid("学习通返回了未支持的链接地址"));
    }
    Ok(url)
}
pub fn trusted(url: &Url, raw: &str) -> Result<Url> {
    validate(url.join(raw)?, false)
}
pub fn attachment(url: &Url, raw: &str) -> Result<Url> {
    if raw.trim().is_empty() || re!(r"(?i)^\s*(?:#|javascript:)").is_match(raw) {
        return Err(Error::invalid("无下载地址"));
    }
    validate(url.join(raw)?, true)
}

fn encode(value: &str) -> String {
    // The login form requires the official client's field encoding.
    let key = b"u2oh6Vu^HWe4_AES";
    let aes = cbc::Encryptor::<aes::Aes128>::new(key.into(), key.into());
    STANDARD.encode(aes.encrypt_padded_vec_mut::<Pkcs7>(value.as_bytes()))
}
fn login_form(page: &Page, phone: &str, password: &str) -> Result<Form> {
    let doc = page.dom();
    if input(&doc, "#t") != "true" {
        return Err(Error::changed("学习通登录协议发生变化"));
    }
    let mut fields: Form = [
        "fid",
        "refer",
        "t",
        "forbidotherlogin",
        "doubleFactorLogin",
        "independentId",
        "independentNameId",
    ]
    .into_iter()
    .map(|name| (name.into(), input(&doc, &format!("#{name}")).to_owned()))
    .collect();
    fields.extend([
        ("uname".into(), encode(phone)),
        ("password".into(), encode(password)),
        ("validate".into(), String::new()),
    ]);
    Ok(fields)
}
fn failure(err: reqwest::Error) -> Error {
    use std::error::Error as _;
    let mut e = err.source();
    let mut cause = String::new();
    while let Some(inner) = e {
        cause.push_str(&inner.to_string().to_lowercase());
        e = inner.source();
    }
    if re!(r"certificate|ssl|tls|证书").is_match(&cause) {
        return Error::new(502, "LEARNING_TLS", "学习通证书校验失败");
    }
    let reason = if err.is_timeout() {
        "连接超时"
    } else if cause.contains("dns") {
        "域名解析失败"
    } else {
        "网络连接中断"
    };
    Error::new(
        502,
        "LEARNING_NETWORK",
        format!("学习通{reason}，请稍后重试"),
    )
}

/// An opaque page operation. An optional caller policy can pause or drop
/// in-flight reads without gaining access to login fields or cookie storage.
pub type PageFuture<'a> = BoxFuture<'a, Result<Page>>;
pub trait RequestPolicy: Send + Sync {
    fn run<'a>(&'a self, request: PageFuture<'a>) -> PageFuture<'a>;
}

#[cfg(feature = "test-support")]
type Responder = dyn Fn(&reqwest::Request) -> Result<http::Response<Vec<u8>>> + Send + Sync;
/// A synthetic transport for offline tests. Use only with invented credentials.
#[cfg(feature = "test-support")]
#[derive(Clone)]
pub struct Fixture(Arc<Responder>);
#[cfg(feature = "test-support")]
impl Fixture {
    pub fn new(
        reply: impl Fn(&reqwest::Request) -> Result<http::Response<Vec<u8>>> + Send + Sync + 'static,
    ) -> Self {
        Self(Arc::new(reply))
    }
    pub fn html(content: impl Into<Vec<u8>>) -> Result<http::Response<Vec<u8>>> {
        Ok(http::Response::new(content.into()))
    }
}

#[derive(Clone, Default)]
pub struct ChaoxingClient {
    policy: Option<Arc<dyn RequestPolicy>>,
    #[cfg(feature = "test-support")]
    fixture: Option<Fixture>,
}
impl ChaoxingClient {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_policy(mut self, policy: Arc<dyn RequestPolicy>) -> Self {
        self.policy = Some(policy);
        self
    }
    #[cfg(feature = "test-support")]
    pub fn with_fixture(mut self, fixture: Fixture) -> Self {
        self.fixture = Some(fixture);
        self
    }

    /// Each login starts with a new cookie jar. Dropping this client does not
    /// affect a session already returned to the caller.
    pub async fn login(&self, user: &str, password: &str) -> Result<Session> {
        if user.trim().is_empty()
            || user.chars().any(char::is_control)
            || password.is_empty()
            || password.contains('\0')
        {
            return Err(Error::invalid("请输入有效的学习通账号和密码"));
        }
        let session = Session::new(self.clone())?;
        session.sign_in(user, password).await?;
        Ok(session)
    }
}

#[derive(Clone)]
pub struct Session {
    http: Client,
    files: Client,
    pub(crate) owner: Arc<()>,
    settings: ChaoxingClient,
}
impl Session {
    fn new(settings: ChaoxingClient) -> Result<Self> {
        let client = || {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(120))
                .user_agent(concat!(
                    "Mozilla/5.0 ChaoxingSDK/",
                    env!("CARGO_PKG_VERSION")
                ))
        };
        Ok(Self {
            http: client().cookie_store(true).build()?,
            files: client().build()?,
            settings,
            owner: Arc::new(()),
        })
    }
    pub fn with_policy(&self, policy: Option<Arc<dyn RequestPolicy>>) -> Self {
        let mut next = self.clone();
        next.settings.policy = policy;
        next
    }

    pub fn same_session(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.owner, &other.owner)
    }

    #[cfg(feature = "test-support")]
    pub fn offline() -> Result<Self> {
        Self::new(ChaoxingClient::new().with_fixture(Fixture::new(|_| Err(Error::cancelled()))))
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<Response> {
        #[cfg(feature = "test-support")]
        if let Some(mock) = &self.settings.fixture {
            use reqwest::ResponseBuilderExt;
            let req = request.build()?;
            let reply = (mock.0)(&req)?;
            let (parts, body) = reply.into_parts();
            let mut reply = http::Response::builder()
                .url(req.url().clone())
                .status(parts.status)
                .body(body)
                .map_err(|_| Error::changed("响应无效"))?;
            *reply.headers_mut() = parts.headers;
            return Ok(reply.into());
        }
        request.send().await.map_err(failure)
    }

    async fn request(
        &self,
        address: &Url,
        mut form: Option<&Form>,
        download: bool,
    ) -> Result<Response> {
        let mut url = validate(address.clone(), download)?;
        let referer = if cdn(&url) {
            "https://mooc1.chaoxing.com/".to_string()
        } else {
            format!("{}/", url.origin().ascii_serialization())
        };
        for _ in 0..10 {
            let mut attempt = 0;
            let response = loop {
                let req = if cdn(&url) {
                    self.files.get(url.clone()).header("referer", &referer)
                } else if let Some(data) = form {
                    self.http.post(url.clone()).form(data)
                } else {
                    self.http.get(url.clone())
                };
                let seconds = if download { 120 } else { 30 };
                match self.send(req.timeout(Duration::from_secs(seconds))).await {
                    Ok(r) => break r,
                    Err(e) if e.code == "LEARNING_NETWORK" && form.is_none() && attempt < 2 => {
                        tokio::time::sleep(Duration::from_millis(500 << attempt)).await;
                        attempt += 1;
                    }
                    Err(e) => return Err(e),
                }
            };
            if response.status().is_redirection()
                && let Some(location) = response
                    .headers()
                    .get("location")
                    .and_then(|s| s.to_str().ok())
            {
                let next = validate(url.join(location)?, download)?;
                if form.is_some() && !matches!(response.status().as_u16(), 301..=303) {
                    return Err(Error::changed("学习通要求重复提交表单，已停止请求"));
                }
                form = None;
                url = next;
                continue;
            }
            if !response.status().is_success() {
                return Err(Error::new(
                    502,
                    "LEARNING_HTTP",
                    format!("学习通请求失败（HTTP {}）", response.status().as_u16()),
                ));
            }
            return Ok(response);
        }
        Err(Error::invalid("学习通重定向次数过多"))
    }
    pub(crate) async fn text(&self, address: &Url, body: Option<&Form>) -> Result<Page> {
        let read = async {
            const LIMIT: usize = 16 * 1024 * 1024;
            let mut response = self.request(address, body, false).await?;
            if response
                .content_length()
                .is_some_and(|size| size > LIMIT as u64)
            {
                return Err(Error::changed("学习通页面过大"));
            }
            let url = response.url().clone();
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(failure)? {
                if chunk.len() > LIMIT - data.len() {
                    return Err(Error::changed("学习通页面过大"));
                }
                data.extend_from_slice(&chunk);
            }
            let mut decoded = http::Response::new(data);
            *decoded.headers_mut() = std::mem::take(response.headers_mut());
            let html = Response::from(decoded).text().await.map_err(failure)?;
            Ok(Page { html, url })
        };
        if let Some(policy) = &self.settings.policy {
            policy.run(Box::pin(read)).await
        } else {
            read.await
        }
    }

    pub(crate) async fn transfer(&self, url: &Url) -> Result<Response> {
        self.request(url, None, true).await
    }
    async fn sign_in(&self, phone: &str, password: &str) -> Result<()> {
        let base = Url::parse(PASSPORT)?;
        let landing = self
            .text(&base.join("login?newversion=true")?, None)
            .await?;
        let fields = login_form(&landing, phone, password)?;
        let result = self.text(&base.join("fanyalogin")?, Some(&fields)).await?;
        let result: Value = serde_json::from_str(&result.html).map_err(|_| {
            Error::new(
                401,
                "LEARNING_VERIFICATION",
                "学习通登录未成功，请在官方页面完成验证",
            )
        })?;
        if result["containTwoFactorLogin"] == true {
            return Err(Error::new(
                401,
                "LEARNING_VERIFICATION",
                "学习通要求二次验证，请先在官方页面完成验证",
            ));
        }
        let target = result["url"].as_str().unwrap_or("");
        if result["status"] != true || target.is_empty() {
            return Err(Error::new(
                401,
                "LEARNING_LOGIN",
                "学习通登录未成功，请检查账号密码或在官方页面完成验证码验证",
            ));
        }
        let raw = urlencoding::decode(target).map_err(|_| Error::invalid("登录链接无效"))?;
        let signed_in = self.text(&trusted(&base, &raw)?, None).await?;
        if signed_in.url.origin() == base.origin() && signed_in.url.path().starts_with("/login") {
            return Err(Error::new(
                401,
                "LEARNING_VERIFICATION",
                "学习通仍需在官方页面完成验证",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trusted_hosts_and_download_only_cdn() {
        let base = Url::parse(PASSPORT).unwrap();
        for url in [
            "https://outside.invalid/",
            "https://chaoxing.com.outside.invalid/",
            "https://account@i.chaoxing.com/",
            "http://d0.cldisk.com/x",
            "https://d0.cldisk.com:8443/x",
            "javascript:void(0)",
        ] {
            assert!(attachment(&base, url).is_err());
            assert!(trusted(&base, url).is_err())
        }
        let cdn_url = "https://d0.cldisk.com/download";
        assert!(trusted(&base, cdn_url).is_err());
        assert!(cdn(&attachment(&base, cdn_url).unwrap()));
        assert_eq!(
            trusted(&base, "http://i.chaoxing.com/").unwrap().scheme(),
            "https"
        );
    }
    #[test]
    fn login_changes_do_not_trigger_a_password_post() {
        let doc = crate::tests::page("<input id=t value=false>");
        assert!(login_form(&doc, "example", "password").is_err());
        let data = crate::tests::page("<input id=t value=true>");
        let fields = login_form(&data, "example", "password").unwrap();
        assert!(
            !fields
                .iter()
                .any(|(_, v)| v == "example" || v == "password")
        );
    }
}
