//! Dispatch is decided before authentication and never retried on a different path.
use crate::{Error, Result, transport};
use reqwest::{Request, RequestBuilder, Response, header};
use std::sync::Arc;
use url::Url;
pub(crate) trait Gateway: Send + Sync {
    fn logical_url(&self, raw: &str) -> Result<Url>;
    fn url(&self, url: &Url) -> Result<Url>;
    fn normalize(&self, text: String) -> String;
    fn route(&self, request: &mut Request) -> Result<()>;
    fn redirect(&self, original: &Url, wire: &Url, location: &str) -> Result<Url>;
    fn unavailable(&self) -> Error;
}
fn direct_error(error: Error) -> Error {
    if !matches!(error.code, "JWGL_TIMEOUT" | "REMOTE_REQUEST_FAILED") {
        return error;
    }
    Error::new(401, "WEBVPN_REQUIRED", "校内服务无法直连，需要登录 WebVPN")
}
#[derive(Clone)]
enum Mode {
    Default,
    #[cfg(feature = "test-support")]
    Fixture(Fixture),
    Physical(Arc<transport::Physical>),
    #[cfg_attr(not(feature = "webvpn"), allow(dead_code))]
    Gateway(Arc<dyn Gateway>),
}
#[derive(Clone)]
pub(crate) struct Channel {
    inner: reqwest::Client,
    mode: Mode,
    guard: Option<(super::Snapshot, crate::AccessPolicy)>,
}
impl From<reqwest::Client> for Channel {
    fn from(inner: reqwest::Client) -> Self {
        Self {
            inner,
            guard: None,
            mode: Mode::Default,
        }
    }
}
impl Channel {
    pub(crate) fn check_current(&self) -> Result<()> {
        if let Some((snapshot, _)) = &self.guard {
            snapshot.check()?;
        }
        Ok(())
    }
    pub(crate) fn bind(mut self, guard: super::Snapshot, policy: crate::AccessPolicy) -> Self {
        self.guard = Some((guard, policy));
        self
    }
    #[cfg(feature = "test-support")]
    pub(crate) fn fixture(fixture: Fixture) -> Result<Self> {
        Ok(Self {
            inner: transport::client(1)?.no_proxy().build()?,
            mode: Mode::Fixture(fixture),
            guard: None,
        })
    }

    pub fn get(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.inner.get(url)
    }
    pub fn post(&self, url: impl reqwest::IntoUrl) -> RequestBuilder {
        self.inner.post(url)
    }
    pub fn via_vpn(&self) -> bool {
        matches!(self.mode, Mode::Gateway(_))
    }

    pub fn physical(route: transport::Route, seconds: u64) -> Result<Self> {
        // The inner client only serializes requests. execute() owns dispatch.
        Ok(Self {
            inner: transport::client(seconds)?.no_proxy().build()?,
            guard: None,
            mode: Mode::Physical(Arc::new(transport::Physical::new(route, seconds)?)),
        })
    }

    pub fn for_cas(&self) -> Result<Self> {
        match &self.mode {
            Mode::Physical(client) => Ok(Self {
                inner: self.inner.clone(),
                guard: self.guard.clone(),
                mode: Mode::Physical(Arc::new(client.separate_session(10)?)),
            }),
            Mode::Gateway(_) => Ok(self.clone()),
            #[cfg(feature = "test-support")]
            Mode::Fixture(_) => Ok(self.clone()),
            Mode::Default => Err(Error::remote()),
        }
    }
    pub fn opening_error(&self, error: Error) -> Error {
        if self.via_vpn() || !matches!(self.guard, Some((_, crate::AccessPolicy::Auto))) {
            error
        } else {
            direct_error(error)
        }
    }
    #[cfg(feature = "webvpn")]
    pub(crate) fn gateway(inner: reqwest::Client, codec: impl Gateway + 'static) -> Self {
        Self {
            inner,
            guard: None,
            mode: Mode::Gateway(Arc::new(codec)),
        }
    }
    pub(crate) fn logical_url(&self, raw: &str) -> Result<Url> {
        match &self.mode {
            Mode::Gateway(g) => g.logical_url(raw),
            _ => Ok(Url::parse(raw)?),
        }
    }
    pub fn public_link(&self, url: Url) -> Result<Url> {
        self.check_current()?;
        match &self.mode {
            Mode::Gateway(g) => g.url(&url),
            _ => Ok(url),
        }
    }
    pub fn normalize(&self, text: String) -> String {
        match &self.mode {
            Mode::Gateway(g) => g.normalize(text),
            _ => text,
        }
    }
    pub async fn send(&self, b: RequestBuilder) -> Result<Response> {
        self.execute(b.build()?).await
    }
    pub(crate) fn route(&self, req: &mut Request) -> Result<()> {
        if let Mode::Gateway(g) = &self.mode {
            g.route(req)?;
        }
        Ok(())
    }
    pub async fn execute(&self, req: Request) -> Result<Response> {
        self.check_current()?;
        let result = self.dispatch(req).await;
        // A switch during the final request must invalidate the response too.
        self.check_current()?;
        result
    }
    async fn dispatch(&self, mut req: Request) -> Result<Response> {
        #[cfg(feature = "test-support")]
        if let Mode::Fixture(mock) = &self.mode {
            use reqwest::ResponseBuilderExt;
            let reply = (mock.0)(&req)?;
            let (parts, data) = reply.into_parts();
            let mut response = http::Response::builder()
                .url(req.url().clone())
                .status(parts.status)
                .body(data)
                .map_err(|_| Error::parse())?;
            *response.headers_mut() = parts.headers;
            return bounded(response.into(), 32 * 1024 * 1024).await;
        }
        if let Mode::Physical(client) = &self.mode {
            return client.execute(req).await;
        }
        let original = req.url().clone();
        self.route(&mut req)?;
        let mut response = self.inner.execute(req).await.map_err(|e| {
            if let Mode::Gateway(g) = &self.mode {
                g.unavailable()
            } else if e.is_timeout() {
                Error::new(502, "JWGL_TIMEOUT", "教务暂时无法连接")
            } else {
                Error::remote()
            }
        })?;
        if let Mode::Gateway(g) = &self.mode
            && let Some(h) = response.headers().get(header::LOCATION)
        {
            let loc = h.to_str().map_err(|_| Error::remote())?;
            let target = g.redirect(&original, response.url(), loc)?;
            response.headers_mut().insert(
                header::LOCATION,
                target.as_str().parse().map_err(|_| Error::remote())?,
            );
        }
        bounded(response, 32 * 1024 * 1024).await
    }
}

/// Cap decoded payloads, including chunked and compressed responses.
/// Bound-interface traffic already applies the same limit while decompressing.
pub(crate) async fn bounded(mut reply: Response, limit: usize) -> Result<Response> {
    use reqwest::ResponseBuilderExt;
    if reply.content_length().is_some_and(|n| n > limit as u64) {
        return Err(Error::remote());
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await? {
        if chunk.len() > limit - data.len() {
            return Err(Error::remote());
        }
        data.extend_from_slice(&chunk);
    }
    let mut out = http::Response::builder()
        .url(reply.url().clone())
        .status(reply.status())
        .version(reply.version())
        .body(data)
        .map_err(|_| Error::remote())?;
    *out.headers_mut() = std::mem::take(reply.headers_mut());
    Ok(out.into())
}

/// In-memory transport for synthetic tests. The handler receives every
/// request, including login forms. Never use real credentials with fixtures.
#[cfg(feature = "test-support")]
type Respond = dyn Fn(&Request) -> Result<http::Response<Vec<u8>>> + Send + Sync;
#[cfg(feature = "test-support")]
#[derive(Clone)]
pub struct Fixture(Arc<Respond>);
#[cfg(feature = "test-support")]
impl Fixture {
    pub fn new(
        handler: impl Fn(&Request) -> Result<http::Response<Vec<u8>>> + Send + Sync + 'static,
    ) -> Self {
        Self(Arc::new(handler))
    }
    pub fn html(reply: impl Into<Vec<u8>>) -> Result<http::Response<Vec<u8>>> {
        Ok(http::Response::new(reply.into()))
    }
}
