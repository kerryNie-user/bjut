use crate::{Error, Result, Value, json, platform};
use reqwest::{Method, StatusCode, redirect::Policy};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::AsyncWriteExt;
use zeroize::Zeroizing;

const STAR: &str = "/user/starred/kerryNie-user/bjut";
const ISSUES: &str = "/repos/kerryNie-user/bjut/issues";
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
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Null);
    }
    if bytes.len() > LIMIT {
        return Err(unavailable());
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
    let out = child.wait_with_output().await.map_err(|_| unavailable())?;
    if out.stdout.is_empty() && !out.status.success() {
        return Err(sign_in());
    }
    cli_reply(&out.stdout)
}

pub(super) enum Client {
    Cli,
    Token(Zeroizing<String>),
    #[cfg(test)]
    Local(String),
}

impl Client {
    async fn request(
        &self,
        method: Method,
        route: &str,
        body: Option<Value>,
    ) -> Result<(StatusCode, Value)> {
        let (token, host) = match self {
            Self::Cli => {
                return tokio::time::timeout(Duration::from_secs(22), gh(method, route, body))
                    .await
                    .map_err(|_| unavailable())?;
            }
            Self::Token(t) => (t.as_str(), "https://api.github.com"),
            #[cfg(test)]
            Self::Local(host) => ("test", host.as_str()),
        };
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(22))
            .redirect(Policy::none())
            .user_agent(concat!("BJUT/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| unavailable())?;
        let mut req = client
            .request(method, format!("{host}{route}"))
            .bearer_auth(token)
            .header("Accept", "application/vnd.github+json");
        if let Some(data) = body {
            req = req.json(&data);
        }
        let mut res = req.send().await.map_err(|_| unavailable())?;
        let status = res.status();
        if !status.is_success() {
            return Ok((status, Value::Null));
        }
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| unavailable())? {
            if data.len() + chunk.len() > LIMIT {
                return Err(unavailable());
            }
            data.extend_from_slice(&chunk);
        }
        Ok((status, decode(&data)?))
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
}
