use crate::{Error, Result, Value, json, platform};
use http_body_util::{BodyExt, Limited};
use octocrab::Octocrab;
use reqwest::{Method, StatusCode, redirect::Policy};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;

const STAR: &str = "/user/starred/kerryNie-user/bjut";
const ISSUES: &str = "/repos/kerryNie-user/bjut/issues";
const TIMEOUT: Duration = Duration::from_secs(22);
const LIMIT: usize = 4 * 1024 * 1024;

pub(super) fn cli() -> Option<&'static str> {
    #[cfg(windows)]
    const PATHS: &[&str] = &[r"C:\Program Files\GitHub CLI\gh.exe"];
    #[cfg(not(windows))]
    const PATHS: &[&str] = &[
        "/opt/homebrew/bin/gh",
        "/usr/local/bin/gh",
        "/usr/bin/gh",
        "/snap/bin/gh",
    ];
    PATHS.iter().copied().find(|file| Path::new(file).is_file())
}

pub(super) fn unavailable() -> Error {
    Error::new(503, "GITHUB_OFFLINE", "暂时无法连接 GitHub")
}
fn sign_in() -> Error {
    Error::new(409, "GITHUB_LOGIN", "请重新连接 GitHub")
}
fn status_error(status: StatusCode) -> Error {
    match status {
        StatusCode::UNAUTHORIZED => sign_in(),
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Error::conflict("请检查 GitHub 账号和仓库权限")
        }
        StatusCode::TOO_MANY_REQUESTS => Error::conflict("GitHub 暂时限制了请求，请稍后再试"),
        StatusCode::UNPROCESSABLE_ENTITY => Error::invalid("GitHub 未接收这条许愿，请检查内容"),
        _ => unavailable(),
    }
}

fn decode(bytes: &[u8]) -> Result<Value> {
    if bytes.len() > LIMIT {
        return Err(unavailable());
    }
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    serde_json::from_slice(bytes).map_err(|_| unavailable())
}
fn cli_reply(raw: &[u8]) -> Result<(StatusCode, Value)> {
    let end = raw
        .windows(4)
        .position(|b| b == b"\r\n\r\n")
        .map(|n| n + 4)
        .or_else(|| raw.windows(2).position(|b| b == b"\n\n").map(|n| n + 2))
        .ok_or_else(unavailable)?;
    let http = std::str::from_utf8(&raw[..end]).map_err(|_| unavailable())?;
    let status = http
        .lines()
        .next()
        .and_then(|l| l.strip_prefix("HTTP/"))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|n| StatusCode::from_bytes(n.as_bytes()).ok())
        .ok_or_else(unavailable)?;
    Ok((
        status,
        if status.is_success() {
            decode(&raw[end..])?
        } else {
            Value::Null
        },
    ))
}

// Use the signed-in CLI directly. Never extract the user's CLI token or pass issue text as arguments.
async fn gh(method: Method, route: &str, body: Option<Value>) -> Result<(StatusCode, Value)> {
    let file = cli().ok_or_else(sign_in)?;
    let mut command = platform::command(file);
    command
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_PAGER", "cat")
        .env("NO_COLOR", "1")
        .env_remove("GH_DEBUG")
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .args([
            "api",
            "--hostname",
            "github.com",
            "--include",
            "--method",
            method.as_str(),
            route,
        ])
        .stdout(Stdio::piped());
    if body.is_some() {
        command.args(["--input", "-"]).stdin(Stdio::piped());
    }
    let mut child = command.spawn().map_err(|_| sign_in())?;
    if let Some(value) = body {
        let mut pipe = child.stdin.take().ok_or_else(unavailable)?;
        pipe.write_all(&serde_json::to_vec(&value)?)
            .await
            .map_err(|_| unavailable())?;
    }
    let mut raw = Vec::new();
    let bound = (LIMIT + 64 * 1024) as u64;
    child
        .stdout
        .take()
        .ok_or_else(unavailable)?
        .take(bound + 1)
        .read_to_end(&mut raw)
        .await
        .map_err(|_| unavailable())?;
    if raw.len() as u64 > bound {
        return Err(unavailable());
    }
    let status = child.wait().await.map_err(|_| unavailable())?;
    if raw.is_empty() && !status.success() {
        return Err(sign_in());
    }
    cli_reply(&raw)
}

pub(super) enum Client {
    Cli,
    Rest(Box<Octocrab>),
}

impl Client {
    pub(super) fn token(value: &str) -> Result<Self> {
        if !re!(r"^[A-Za-z0-9_.-]{20,255}$").is_match(value) {
            return Err(Error::invalid("GitHub 令牌格式无效"));
        }
        Self::rest(value, "https://api.github.com")
    }

    #[cfg(test)]
    pub(super) fn local(host: &str) -> Self {
        Self::rest("test", host).unwrap()
    }

    fn rest(token: &str, host: &str) -> Result<Self> {
        let builder = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .retry(reqwest::retry::never())
            .redirect(Policy::none());
        #[cfg(test)]
        let builder = if host.starts_with("http://127.0.0.1:") {
            builder.no_proxy()
        } else {
            builder
        };
        #[cfg(not(test))]
        let builder = builder.https_only(true);
        let transport = builder.build().map_err(|_| unavailable())?;
        Self::with_transport(token, host, transport)
    }

    fn with_transport(token: &str, host: &str, transport: reqwest::Client) -> Result<Self> {
        let client = Octocrab::builder()
            .base_uri(host)
            .map_err(|_| unavailable())?
            .personal_token(token.to_owned())
            .add_header(
                reqwest::header::ACCEPT,
                "application/vnd.github+json".into(),
            )
            .add_header(
                reqwest::header::USER_AGENT,
                concat!("BJUT/", env!("CARGO_PKG_VERSION")).into(),
            )
            .build_with_reqwest(transport)
            .map_err(|_| unavailable())?;
        Ok(Self::Rest(Box::new(client)))
    }

    async fn request(
        &self,
        method: Method,
        route: &str,
        body: Option<Value>,
    ) -> Result<(StatusCode, Value)> {
        // Only relative GitHub API routes are generated by this module.
        if !route.starts_with('/') || route.starts_with("//") {
            return Err(unavailable());
        }
        tokio::time::timeout(TIMEOUT, async {
            let Self::Rest(client) = self else {
                return gh(method, route, body).await;
            };
            // The public API distinguishes 204 and 404. Keep raw status and
            // enforce the decoded-byte budget before parsing the response.
            let response = match method {
                Method::GET => client._get(route).await,
                Method::PUT => client._put(route, body.as_ref()).await,
                Method::POST => client._post(route, body.as_ref()).await,
                _ => return Err(unavailable()),
            }
            .map_err(|_| unavailable())?;
            let status = response.status();
            if !status.is_success() {
                return Ok((status, Value::Null));
            }
            let data = Limited::new(response.into_body(), LIMIT)
                .collect()
                .await
                .map_err(|_| unavailable())?
                .to_bytes();
            Ok((status, decode(&data)?))
        })
        .await
        .map_err(|_| unavailable())?
    }

    async fn get(&self, route: &str) -> Result<Value> {
        match self.request(Method::GET, route, None).await? {
            (StatusCode::OK, data) => Ok(data),
            (code, _) => Err(status_error(code)),
        }
    }
    pub async fn identity(&self) -> Result<(i64, String)> {
        let profile = self.get("/user").await?;
        let id = profile["id"]
            .as_i64()
            .filter(|v| *v > 0)
            .ok_or_else(sign_in)?;
        let login = profile["login"]
            .as_str()
            .filter(|s| re!(r"^[A-Za-z0-9-]{1,39}$").is_match(s))
            .ok_or_else(sign_in)?;
        Ok((id, login.to_owned()))
    }
    pub async fn starred(&self) -> Result<bool> {
        match self.request(Method::GET, STAR, None).await?.0 {
            StatusCode::NO_CONTENT => Ok(true),
            StatusCode::NOT_FOUND => Ok(false),
            code => Err(status_error(code)),
        }
    }
    pub async fn star(&self) -> Result<()> {
        let status = self.request(Method::PUT, STAR, None).await?.0;
        if status != StatusCode::NO_CONTENT {
            return Err(status_error(status));
        }
        Ok(())
    }

    pub async fn existing(
        &self,
        id: i64,
        name: &str,
        marker: &str,
        created: i64,
    ) -> Result<Option<i64>> {
        let since = chrono::DateTime::from_timestamp(created - 86400, 0)
            .ok_or_else(unavailable)?
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        for page in 1..=10 {
            let data = self
                .get(&format!(
                    "{ISSUES}?state=all&creator={name}&per_page=100&page={page}&since={since}"
                ))
                .await?;
            let rows = data.as_array().ok_or_else(unavailable)?;
            if let Some(item) = rows.iter().find(|v| {
                v["user"]["id"] == id
                    && v["pull_request"].is_null()
                    && v["body"]
                        .as_str()
                        .is_some_and(|b| b.trim_end().ends_with(marker))
            }) {
                return item["number"]
                    .as_i64()
                    .filter(|n| *n > 0)
                    .map(Some)
                    .ok_or_else(unavailable);
            }
            if rows.len() < 100 {
                return Ok(None);
            }
        }
        // If the check could not finish, do not create a duplicate issue.
        Err(unavailable())
    }
    pub async fn post(&self, title: &str, text: &str, marker: &str) -> Result<i64> {
        let (status, data) = self
            .request(
                Method::POST,
                ISSUES,
                Some(json!({"title":title,"body":format!("{text}\n\n{marker}")})),
            )
            .await?;
        if status != StatusCode::CREATED {
            return Err(status_error(status));
        }
        data["number"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cli_decodes_json_204_and_404_without_using_error_text() {
        let (_, data) = cli_reply(b"HTTP/2.0 200 OK\r\nfoo: bar\r\n\r\n{\"id\":12}").unwrap();
        assert_eq!(data["id"], 12);
        assert_eq!(
            cli_reply(b"HTTP/2.0 204 No Content\r\n\r\n\n").unwrap(),
            (StatusCode::NO_CONTENT, Value::Null)
        );
        assert_eq!(cli_reply(b"HTTP/1.1 204 No Content\n\n").unwrap().0, 204);
        assert_eq!(
            cli_reply(b"HTTP/2.0 404 Not Found\r\n\r\nprivate response").unwrap(),
            (StatusCode::NOT_FOUND, Value::Null)
        );
        assert!(cli_reply(b"{\"id\":12}").is_err());
    }

    #[tokio::test]
    async fn rest_rejects_redirects_oversized_responses_and_untrusted_routes() {
        use axum::{Router, http::HeaderMap, routing::get};
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        let seen = Arc::new(AtomicUsize::new(0));
        let calls = seen.clone();
        let router = Router::new()
            .route(
                "/headers",
                get(|h: HeaderMap| async move {
                    assert_eq!(h["authorization"], "Bearer test");
                    assert_eq!(h["accept"], "application/vnd.github+json");
                    assert!(h["user-agent"].to_str().unwrap().starts_with("BJUT/"));
                    "{}"
                }),
            )
            .route(
                "/first",
                get(|| async { (StatusCode::TEMPORARY_REDIRECT, [("location", "/other")]) }),
            )
            .route(
                "/other",
                get(move || async move {
                    calls.fetch_add(1, Ordering::Relaxed);
                    "{}"
                }),
            )
            .route("/large", get(|| async { vec![b' '; LIMIT + 1] }))
            .route(
                "/denied",
                get(|| async { (StatusCode::UNAUTHORIZED, "confidential") }),
            )
            .route(
                "/busy",
                get(|| async { (StatusCode::TOO_MANY_REQUESTS, "confidential") }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let service = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = Client::local(&host);
        assert!(Client::token("invalid\nheader").is_err());
        assert_eq!(client.get("/headers").await.unwrap(), json!({}));
        assert_eq!(
            client.request(Method::GET, "/first", None).await.unwrap().0,
            307
        );
        assert_eq!(seen.load(Ordering::Relaxed), 0);
        assert!(client.get("//example.invalid/").await.is_err());
        assert!(client.get("https://example.invalid/").await.is_err());
        assert!(client.get("/large").await.is_err());
        assert!(decode(&vec![b' '; LIMIT + 1]).is_err());
        let err = client.get("/denied").await.unwrap_err();
        assert_eq!(err.code, "GITHUB_LOGIN");
        assert!(!err.message.contains("confidential"));
        assert_eq!(client.get("/busy").await.unwrap_err().status, 409);
        // A caller-configured proxy must still be used by the Octocrab transport.
        let transport = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(&host).unwrap())
            .build()
            .unwrap();
        let proxied = Client::with_transport("test", "http://github.invalid", transport).unwrap();
        assert_eq!(proxied.get("/headers").await.unwrap(), json!({}));
        service.abort();
    }

    #[tokio::test]
    #[ignore = "uses a local connection held for the full production timeout"]
    async fn rest_deadline_is_enforced_on_a_stalled_response() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Client::local(&format!("http://{}", listener.local_addr().unwrap()));
        let service = tokio::spawn(async move {
            let _conn = listener.accept().await.unwrap();
            std::future::pending::<()>().await;
        });
        let start = std::time::Instant::now();
        let error = tokio::time::timeout(Duration::from_secs(28), client.identity())
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(error.code, "GITHUB_OFFLINE");
        assert!(start.elapsed() >= Duration::from_secs(21));
        service.abort();
    }
}
