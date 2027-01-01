//! A scoped HTTP transport. DNS is resolved before use, but the URI, Host
//! and TLS server name are always the original school's hostname.
use super::{Interface, ROOT, USER_AGENT};
use crate::{Error, Result};
use ::http::{self, HeaderValue, Uri, header};
use http_body_util::{BodyExt, Limited};
use hyper_tls::HttpsConnector;
use hyper_util::{
    client::legacy::Client,
    rt::{TokioExecutor, TokioIo, TokioTimer},
};
use reqwest::{
    Body, Request, Response, ResponseBuilderExt,
    cookie::{CookieStore, Jar},
};
use std::{
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddrV4},
    pin::Pin,
    sync::{Arc, OnceLock},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{net::TcpStream, time::timeout};
use tower::{Service, ServiceExt};
use tower_http::decompression::Decompression;
use url::Url;

#[derive(Clone, Debug)]
struct Endpoint {
    origin: url::Origin,
    addresses: Vec<Ipv4Addr>,
}

#[derive(Clone, Debug)]
pub struct Route {
    interface: Interface,
    targets: Arc<[Endpoint]>,
}

impl Route {
    pub async fn resolve(interface: Interface, urls: &[Url]) -> Result<Self> {
        let targets = futures_util::future::try_join_all(urls.iter().map(|url| async {
            let host = url.host_str().ok_or_else(Error::remote)?;
            let addresses = interface
                .resolve(host)
                .await
                .map_err(|_| Error::new(502, "dns_failed", "无法解析校园服务地址"))?;
            Ok::<_, Error>(Endpoint {
                origin: url.origin(),
                addresses,
            })
        }))
        .await?;
        Ok(Self {
            interface,
            targets: targets.into(),
        })
    }

    fn target(&self, url: &Url) -> Option<&Endpoint> {
        if !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        self.targets.iter().find(|e| e.origin == url.origin())
    }

    fn connector(&self) -> Result<HttpsConnector<Self>> {
        static TLS: OnceLock<native_tls::TlsConnector> = OnceLock::new();
        let tls = if let Some(tls) = TLS.get() {
            tls.clone()
        } else {
            let cert = native_tls::Certificate::from_pem(ROOT).map_err(|_| Error::internal())?;
            let tls = native_tls::TlsConnector::builder()
                .add_root_certificate(cert)
                .build()
                .map_err(|_| Error::internal())?;
            TLS.get_or_init(|| tls).clone()
        };
        Ok(HttpsConnector::from((self.clone(), tls.into())))
    }

    // No HTTP request, cookies or credentials are sent to check reachability.
    pub async fn reachable(&self) -> Result<()> {
        let connector = self.connector()?;
        futures_util::future::try_join_all(self.targets.iter().map(|endpoint| {
            let connector = connector.clone();
            async move {
                let uri = endpoint
                    .origin
                    .ascii_serialization()
                    .parse::<Uri>()
                    .map_err(|_| Error::remote())?;
                connector.oneshot(uri).await.map_err(|_| Error::remote())?;
                Ok::<_, Error>(())
            }
        }))
        .await?;
        Ok(())
    }

    async fn open(&self, uri: Uri) -> io::Result<TokioIo<TcpStream>> {
        let url = Url::parse(&uri.to_string()).map_err(|_| io::ErrorKind::InvalidInput)?;
        let endpoint = self.target(&url).ok_or(io::ErrorKind::PermissionDenied)?;
        let port = url
            .port_or_known_default()
            .ok_or(io::ErrorKind::InvalidInput)?;
        for ip in &endpoint.addresses {
            if let Ok(Ok(stream)) = timeout(
                Duration::from_secs(3),
                self.interface.connect(SocketAddrV4::new(*ip, port)),
            )
            .await
            {
                stream.set_nodelay(true)?;
                return Ok(TokioIo::new(stream));
            }
        }
        Err(io::ErrorKind::NotConnected.into())
    }
}

impl Service<Uri> for Route {
    type Response = TokioIo<TcpStream>;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = io::Result<Self::Response>> + Send>>;
    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, uri: Uri) -> Self::Future {
        let route = self.clone();
        Box::pin(async move { route.open(uri).await })
    }
}

#[derive(Clone)]
pub struct Physical {
    client: Client<HttpsConnector<Route>, Body>,
    route: Route,
    cookies: Arc<Jar>,
    deadline: Duration,
    limit: usize,
}

impl Physical {
    pub fn new(route: Route, seconds: u64) -> Result<Self> {
        let client = Client::builder(TokioExecutor::new())
            .pool_timer(TokioTimer::new())
            .pool_idle_timeout(Duration::from_secs(25))
            .retry_canceled_requests(false)
            .build(route.connector()?);
        Ok(Self {
            client,
            route,
            cookies: Arc::new(Jar::default()),
            deadline: Duration::from_secs(seconds),
            limit: 32 * 1024 * 1024,
        })
    }

    pub fn separate_session(&self, seconds: u64) -> Result<Self> {
        Self::new(self.route.clone(), seconds)
    }

    pub async fn execute(&self, mut req: Request) -> Result<Response> {
        let url = req.url().clone();
        if self.route.target(&url).is_none() {
            return Err(Error::remote());
        }
        let deadline = req.timeout().copied().unwrap_or(self.deadline);
        let headers = req.headers_mut();
        headers.remove(header::HOST);
        headers
            .entry(header::USER_AGENT)
            .or_insert(HeaderValue::from_static(USER_AGENT));
        headers
            .entry(header::ACCEPT)
            .or_insert(HeaderValue::from_static("*/*"));
        if let Some(value) = self.cookies.cookies(&url) {
            headers.entry(header::COOKIE).or_insert(value);
        }
        let req: http::Request<Body> = req.try_into()?;
        timeout(deadline, async {
            let res = Decompression::new(self.client.clone())
                .oneshot(req)
                .await
                .map_err(|_| Error::remote())?;
            let (parts, body) = res.into_parts();
            let data = Limited::new(body, self.limit)
                .collect()
                .await
                .map_err(|_| Error::remote())?
                .to_bytes();
            self.cookies
                .set_cookies(&mut parts.headers.get_all(header::SET_COOKIE).iter(), &url);
            let mut response = http::Response::builder()
                .status(parts.status)
                .version(parts.version)
                .url(url)
                .body(data)
                .map_err(|_| Error::remote())?;
            *response.headers_mut() = parts.headers;
            Ok(Response::from(response))
        })
        .await
        .map_err(|_| Error::new(504, "JWGL_TIMEOUT", "校园服务响应超时"))?
    }
}

pub(crate) async fn portal(
    routes: &super::campus::Routes,
    guard: &super::Snapshot,
    url: Url,
    expected_ip: Option<Ipv4Addr>,
) -> Result<Response> {
    let interfaces = routes.interfaces(true).await.map_err(|_| Error::remote())?;
    let selected = interfaces
        .into_iter()
        .find(|i| expected_ip.is_none_or(|ip| ip == i.local))
        .ok_or_else(|| {
            if expected_ip.is_some() {
                Error::new(
                    409,
                    "NETWORK_CHANGED",
                    "Wi-Fi 地址已变化，请重新检查当前连接",
                )
            } else {
                Error::remote()
            }
        })?;
    let route = Route::resolve(selected, std::slice::from_ref(&url)).await?;
    let mut client = Physical::new(route, 5)?;
    client.limit = 1024 * 1024;
    let mut req = Request::new(http::Method::GET, url);
    req.headers_mut().insert(
        header::USER_AGENT,
        HeaderValue::from_static("BJUTNetwork/0.1"),
    );
    guard.check()?;
    client.execute(req).await.map_err(|err| {
        if err.code == "JWGL_TIMEOUT" {
            Error::new(504, "portal_timeout", "认证服务响应超时")
        } else {
            err
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::Full;
    use hyper::body::{Bytes, Incoming};
    use hyper::{server::conn::http1, service::service_fn};
    use tokio::net::TcpListener;

    async fn fixture() -> (Route, Url, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = Url::parse(&format!("http://campus.invalid:{port}/")).unwrap();
        async fn respond(
            req: http::Request<Incoming>,
        ) -> http::Result<http::Response<Full<Bytes>>> {
            let mut response = http::Response::builder();
            let data = match req.uri().path() {
                "/slow" => {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    Bytes::from_static(b"late")
                }
                "/redirect" => {
                    response = response.status(307).header(header::LOCATION, "/next");
                    Bytes::new()
                }
                "/compressed" => {
                    use std::io::Write;
                    let mut bytes =
                        flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
                    bytes.write_all(b"test response").unwrap();
                    response = response.header(header::CONTENT_ENCODING, "gzip");
                    bytes.finish().unwrap().into()
                }
                _ => {
                    let headers = req.headers();
                    assert!(
                        headers[header::HOST]
                            .to_str()
                            .unwrap()
                            .starts_with("campus.invalid:")
                    );
                    assert!(
                        headers[header::USER_AGENT]
                            .to_str()
                            .unwrap()
                            .contains("BJUT-SDK/")
                    );
                    response = response
                        .header(header::SET_COOKIE, "demo=ok; HttpOnly; Path=/")
                        .header(header::LOCATION, "/next");
                    Bytes::copy_from_slice(
                        headers
                            .get(header::COOKIE)
                            .map_or(b"empty", |h| h.as_bytes()),
                    )
                }
            };
            response.body(Full::new(data))
        }
        let handle = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(socket), service_fn(respond))
                        .await;
                });
            }
        });
        let route = Route {
            interface: Interface::loopback(),
            targets: vec![Endpoint {
                origin: url.origin(),
                addresses: vec![Ipv4Addr::LOCALHOST],
            }]
            .into(),
        };
        (route, url, handle)
    }

    #[tokio::test]
    async fn http_preserves_original_origin_and_isolated_cookies() {
        let (route, url, server) = fixture().await;
        let client = Physical::new(route, 3).unwrap();
        let req = |path: &str| Request::new(http::Method::GET, url.join(path).unwrap());
        let response = client.execute(req("/")).await.unwrap();
        assert_eq!(response.url(), &url);
        assert_eq!(response.text().await.unwrap(), "empty");
        assert_eq!(
            client
                .execute(req("/"))
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            "demo=ok"
        );
        let cas = client.separate_session(3).unwrap();
        assert_eq!(
            cas.execute(req("/")).await.unwrap().text().await.unwrap(),
            "empty"
        );
        assert!(
            client
                .execute(req("http://elsewhere.invalid/"))
                .await
                .is_err()
        );
        assert!(
            client
                .execute(req("/redirect"))
                .await
                .unwrap()
                .status()
                .is_redirection()
        );
        assert_eq!(
            client
                .execute(req("/compressed"))
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            "test response"
        );
        let mut bounded = client.separate_session(3).unwrap();
        bounded.limit = 5;
        assert!(bounded.execute(req("/compressed")).await.is_err());
        let mut short = req("/slow");
        *short.timeout_mut() = Some(Duration::from_millis(50));
        assert_eq!(
            client.execute(short).await.unwrap_err().code,
            "JWGL_TIMEOUT"
        );
        server.abort();
    }
}
