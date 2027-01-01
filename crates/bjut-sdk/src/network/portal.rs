use super::{Network, dorm};
use crate::{
    Credentials, Error, Result, Value, json,
    transport::{self, string},
};
use futures_util::{StreamExt, stream::FuturesUnordered};
use reqwest::Response;
use std::io::Read;
use url::Url;

use serde::{Deserialize, Serialize};
use std::{
    net::Ipv4Addr,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Environment {
    Campus,
    Dorm,
    #[default]
    Unknown,
}
impl Environment {
    pub fn from_ssid(ssid: Option<&str>) -> Self {
        let ssid = ssid.unwrap_or_default().trim().to_ascii_lowercase();
        if ssid == "bjut_wifi" {
            Self::Campus
        } else if ssid.starts_with("bjut-sushe-") {
            Self::Dorm
        } else {
            Self::Unknown
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Campus => "campus",
            Self::Dorm => "dorm",
            Self::Unknown => "unknown",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Online,
    Captive,
    Unknown,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verification {
    Portal,
    Internet,
    Unknown,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub environment: Environment,
    pub state: State,
    pub verification: Verification,
    pub portal_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct PortalLogin {
    pub environment: Environment,
    pub state: State,
    pub success: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip)]
    connection: Option<Value>,
}
impl PortalLogin {
    /// Optional state for the standalone network tool. It can contain a local
    /// address and SSID. The caller decides whether and where to store it.
    pub fn connection_state(&self) -> Option<&Value> {
        self.connection.as_ref()
    }
    pub fn diagnostic(environment: Environment, error: &Error) -> Self {
        let issue = diagnostic(environment.as_str(), error);
        Self {
            success: false,
            environment,
            state: if issue["state"] == "captive" {
                State::Captive
            } else {
                State::Unknown
            },
            code: Some(string(&issue["code"])),
            message: string(&issue["message"]),
            connection: None,
        }
    }
}

/// A single-use, short-lived portal observation. It owns no VPN session.
pub struct Observation {
    status: NetworkStatus,
    direct: Direct,
    at: Instant,
}
pub(super) struct Direct {
    routes: Arc<transport::campus::Routes>,
    guard: transport::Snapshot,
    #[cfg(feature = "test-support")]
    fixture: Option<transport::Fixture>,
}
impl Direct {
    pub(super) async fn portal(&self, url: Url, expected: Option<Ipv4Addr>) -> Result<Response> {
        self.guard.check()?;
        #[cfg(feature = "test-support")]
        if let Some(mock) = &self.fixture {
            let client = transport::Channel::fixture(mock.clone())?;
            return client.send(client.get(url)).await;
        }
        transport::portal(&self.routes, &self.guard, url, expected).await
    }

    async fn public(&self, url: &str) -> Result<Response> {
        self.guard.check()?;
        #[cfg(feature = "test-support")]
        if let Some(mock) = &self.fixture {
            let client = transport::Channel::fixture(mock.clone())?;
            return client.send(client.get(url)).await;
        }
        Ok(transport::client(5)?.build()?.get(url).send().await?)
    }
}
impl Network<'_> {
    /// Inspect the connection without signing in. A known SSID is a hint,
    /// never permission to submit credentials.
    pub async fn probe(&self, hint: Environment) -> Result<Observation> {
        let direct = Direct {
            guard: self.0.connectivity.portal_snapshot(),
            routes: self.0.routes.clone(),
            #[cfg(feature = "test-support")]
            fixture: self.0.fixture.clone(),
        };
        let measured = if hint == Environment::Unknown {
            probe(&direct).await
        } else {
            Probe::Portal(hint.as_str(), online(&direct, hint.as_str()).await)
        };
        direct.guard.check()?;
        let mut v = json!({});
        measured.apply(&mut v);
        Ok(Observation {
            status: serde_json::from_value(v)?,
            direct,
            at: Instant::now(),
        })
    }
}
impl Observation {
    pub fn status(&self) -> &NetworkStatus {
        &self.status
    }
    /// Login is only permitted after a positive captive response on this connection.
    pub async fn authenticate(self, credentials: Credentials<'_>) -> Result<PortalLogin> {
        self.direct.guard.check()?;
        if self.at.elapsed() > Duration::from_secs(60)
            || self.status.state != State::Captive
            || self.status.verification != Verification::Portal
            || self.status.environment == Environment::Unknown
        {
            return Err(Error::new(409, "portal_not_found", "请重新检查认证门户"));
        }
        let credentials = credentials.validate()?;
        let mut state = None;
        let value = authenticate(
            &self.direct,
            self.status.environment.as_str(),
            credentials.username,
            credentials.password,
            &mut state,
        )
        .await;
        self.direct.guard.check()?;
        let mut login: PortalLogin = match value {
            Ok(v) => serde_json::from_value(v)?,
            Err(e) => PortalLogin::diagnostic(self.status.environment, &e),
        };
        login.connection = state;
        Ok(login)
    }
}

pub const CAMPUS: &str = "http://wlgn.bjut.edu.cn/";
pub const DORM: &str = "http://10.21.221.98/a79.htm";
const MAX: usize = 1024 * 1024;
pub fn token() -> String {
    (rand::random::<u32>() % 100000).to_string()
}
pub fn jsonp(text: &str) -> Result<Value> {
    let capture = re!(r"(?s)^[A-Za-z_$][\w.$]*\s*\((.*)\)\s*;?$")
        .captures(text.trim())
        .ok_or_else(Error::parse)?;
    Ok(serde_json::from_str(&capture[1])?)
}

pub(super) fn http_error(e: reqwest::Error) -> Error {
    if e.is_timeout() {
        return Error::new(504, "portal_timeout", "认证服务响应超时");
    }
    if let Some(status) = e.status() {
        return Error::new(
            502,
            "portal_http",
            format!("认证服务返回 HTTP {}", status.as_u16()),
        );
    }
    Error::remote()
}
pub(super) fn diagnostic(env: &str, e: &Error) -> Value {
    match e.code {
        "dns_failed" | "portal_timeout" => failure(env, e.code),
        "PARSER_CHANGED" => result(
            env,
            "unknown",
            false,
            "无法识别认证门户返回的内容。",
            "portal_format",
        ),
        "REMOTE_REQUEST_FAILED" => failure(env, "request_failed"),
        _ => result(env, "unknown", false, &e.message, e.code),
    }
}
// Keep unfamiliar gateway messages, never the request URL, account or password.
pub(super) fn rejected(env: &str, code: &str, reply: &Value, user: &str, pw: &str) -> Value {
    let mut res = failure(env, code);
    if code == "login_failed" {
        let mut msg = string(&reply["msg"]);
        for v in [user, pw].into_iter().filter(|s| !s.is_empty()) {
            msg = msg
                .replace(v, "***")
                .replace(urlencoding::encode(v).as_ref(), "***")
        }
        if !msg.is_empty()
            && !re!(r"(?i)https?://|[<>&=@]|upass|token|cookie|pass(word)?\s*[:：]").is_match(&msg)
        {
            let msg =
                re!(r"\d{4,}|(?:\d{1,3}\.){3}\d{1,3}|\b(?:[a-fA-F0-9]{2}[:-]){5}[a-fA-F0-9]{2}\b")
                    .replace_all(&msg, "***");
            res["message"] = msg
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect::<String>()
                .into();
        }
    }
    res
}
pub async fn body(mut r: Response) -> Result<String> {
    let content = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let mut data = Vec::new();
    while let Some(bytes) = r.chunk().await.map_err(http_error)? {
        if data.len() + bytes.len() > MAX {
            return Err(Error::parse());
        }
        data.extend(bytes);
    }
    if data.starts_with(&[0x1f, 0x8b]) {
        let mut decompressed = Vec::new();
        flate2::read::GzDecoder::new(data.as_slice())
            .take(MAX as u64 + 1)
            .read_to_end(&mut decompressed)?;
        if decompressed.len() > MAX {
            return Err(Error::parse());
        }
        data = decompressed;
    }
    let markup = String::from_utf8_lossy(&data[..data.len().min(4096)]);
    let encoding = re!(r#"(?i)charset\s*=\s*["']?([\w-]+)"#)
        .captures(&content)
        .or_else(|| re!(r#"(?i)<meta[^>]*charset\s*=\s*["']?([\w-]+)"#).captures(&markup))
        .and_then(|c| encoding_rs::Encoding::for_label(c[1].as_bytes()));
    if let Some(encoding) = encoding {
        return Ok(encoding.decode(&data).0.into_owned());
    }
    Ok(match String::from_utf8(data) {
        Ok(s) => s,
        Err(e) => encoding_rs::GB18030.decode(e.as_bytes()).0.into_owned(),
    })
}
async fn campus(link: &Direct, credentials: Option<(&str, &str)>) -> Result<Value> {
    let mut url = Url::parse(CAMPUS)?.join(if credentials.is_some() {
        "/drcom/login"
    } else {
        "/drcom/chkstatus"
    })?;
    let salt = token();
    url.query_pairs_mut()
        .append_pair("callback", &format!("bjut{salt}"));
    if let Some((name, pass)) = credentials {
        url.query_pairs_mut().extend_pairs([
            ("DDDDD", name),
            ("upass", pass),
            ("0MKKey", "123456"),
            ("R1", ""),
            ("R2", ""),
            ("R3", ""),
            ("R6", "0"),
            ("para", ""),
            ("v6ip", ""),
            ("terminal_type", "1"),
            ("lang", "zh-cn"),
            ("jsVersion", "4.2.1"),
        ]);
    }
    url.query_pairs_mut().append_pair("v", &salt);
    let response = link.portal(url, None).await?;
    let raw = body(response.error_for_status().map_err(http_error)?).await?;
    jsonp(&raw)
}
async fn online(link: &Direct, env: &str) -> Result<bool> {
    if env == "dorm" {
        let ctx = dorm::bootstrap(link).await?;
        return dorm::online(link, &ctx).await;
    }
    let reply = campus(link, None).await?;
    match reply["result"].as_i64() {
        Some(1) => Ok(true),
        Some(0) => Ok(false),
        _ => Err(Error::parse()),
    }
}
async fn generic(direct: &Direct, url: &str) -> Result<(&'static str, &'static str)> {
    let response = direct.public(url).await?;
    if response.status() == 204 {
        return Ok(("online", "unknown"));
    }
    let location = response
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| response.url().join(v).ok());
    let text = body(response).await?;
    if url.contains("captive.apple.com") && re!(r"(?i)\bsuccess\b").is_match(&text) {
        return Ok(("online", "unknown"));
    }
    if let Some(target) = location {
        if target.host_str() == Some("wlgn.bjut.edu.cn") {
            return Ok(("captive", "campus"));
        }
        if target.host_str() == Some("10.21.221.98") {
            return Ok(("captive", "dorm"));
        }
    }
    if re!(r"(?i)a79\.htm|authloginport\s*=|/eportal/portal/").is_match(&text) {
        return Ok(("captive", "dorm"));
    }
    if re!(r"(?i)Dr\.COMWebLoginID_1|/drcom/login").is_match(&text) {
        return Ok(("captive", "campus"));
    }
    Err(Error::remote())
}
// Only an explicit portal response establishes that a login is needed.
// Being unable to reach it (even on a known SSID) is not a captive reply.
enum Probe {
    Portal(&'static str, Result<bool>),
    Public(&'static str),
}
impl Probe {
    fn apply(self, data: &mut Value) {
        let (env, state, verification) = match self {
            Self::Portal(env, Ok(up)) => (env, if up { "online" } else { "captive" }, "portal"),
            Self::Portal(env, Err(error)) => {
                let issue = diagnostic(env, &error);
                data["error"] = issue["message"].clone();
                data["errorCode"] = issue["code"].clone();
                (env, "unknown", "unknown")
            }
            Self::Public("online") => ("unknown", "online", "internet"),
            Self::Public(_) => ("unknown", "unknown", "unknown"),
        };
        data["state"] = state.into();
        data["environment"] = env.into();
        data["portalUrl"] = match env {
            "campus" => CAMPUS.into(),
            "dorm" => DORM.into(),
            _ => Value::Null,
        };
        data["verification"] = verification.into();
    }
}
async fn probe(direct: &Direct) -> Probe {
    let generic = async {
        let mut tasks = FuturesUnordered::new();
        for link in [
            "http://connectivitycheck.gstatic.com/generate_204",
            "http://captive.apple.com/hotspot-detect.html",
        ] {
            tasks.push(self::generic(direct, link))
        }
        while let Some(result) = tasks.next().await {
            if let Ok(value) = result {
                return value;
            }
        }
        ("unknown", "unknown")
    };
    let physical = online(direct, "campus");
    tokio::pin!(physical, generic);
    let (fallback, campus) = tokio::select! {
        biased;
        result = &mut generic => {
            if result.1 == "dorm" {
                return Probe::Portal("dorm", online(direct,"dorm").await);
            }
            (result, physical.await)
        },
        result = &mut physical => {
            if result.is_ok() {
                return Probe::Portal("campus", result);
            }
            (generic.await, result)
        }
    };
    match fallback.1 {
        "dorm" => Probe::Portal("dorm", online(direct, "dorm").await),
        "campus" => Probe::Portal("campus", campus),
        // A public hotspot has no obligation to resolve campus domains.
        _ if campus.is_err() => Probe::Public(fallback.0),
        _ => Probe::Portal("campus", campus),
    }
}
pub fn result(env: &str, state: &str, ok: bool, message: &str, code: &str) -> Value {
    let mut v = json!({"environment":env,"state":state,"success":ok,"message":message});
    if !code.is_empty() {
        v["code"] = code.into()
    }
    v
}
pub fn failure(env: &str, code: &str) -> Value {
    let msg = match code {
        "portal_not_found" => "未发现可识别的北工大认证门户。",
        "credential_rejected" => "账号或密码错误。",
        "login_failed" => "认证失败，请稍后重试。",
        "verification_failed" => "认证请求已提交，但联网复核未通过。",
        "account_suffix_mismatch" => "账号后缀与当前宿舍门户不一致，请使用学号或匹配的完整账号。",
        "unsupported_login_method" => "当前宿舍门户认证方式尚不支持。",
        "portal_busy" => "宿舍认证服务繁忙，请稍后重试。",
        "portal_timeout" => "认证服务响应超时。",
        "dns_failed" => "无法解析校园网认证域名。",
        "permission_denied" => "系统拒绝了网络操作，请检查运行程序的网络权限。",
        _ => "认证请求失败，请稍后重试。",
    };
    result(
        env,
        if env == "unknown" {
            "unknown"
        } else {
            "captive"
        },
        false,
        msg,
        code,
    )
}
async fn authenticate(
    link: &Direct,
    env: &str,
    name: &str,
    password: &str,
    state: &mut Option<Value>,
) -> Result<Value> {
    let (verified, saved) = if env == "campus" {
        let reply = campus(link, Some((name, password))).await?;
        if reply["result"] != 1 && reply["result"] != "ok" {
            let code = dorm::message_code(&string(&reply["msg"]));
            return Ok(rejected(env, code, &reply, name, password));
        }
        (
            online(link, env).await,
            json!({"environment":"campus","portalUrl":CAMPUS}),
        )
    } else if env == "dorm" {
        let ctx = dorm::bootstrap(link).await?;
        if let Some(reply) = dorm::login(link, &ctx, name, password).await? {
            return Ok(reply);
        }
        (
            dorm::online(link, &ctx).await,
            json!({"environment":"dorm","context":ctx}),
        )
    } else {
        return Ok(failure(env, "portal_not_found"));
    };
    match verified {
        Ok(true) => (),
        Ok(false) => return Ok(failure(env, "verification_failed")),
        Err(e) => return Ok(diagnostic(env, &e)),
    }
    *state = Some(saved);
    Ok(result(
        env,
        "online",
        true,
        if env == "campus" {
            "校园网认证成功。"
        } else {
            "宿舍网认证成功。"
        },
        "",
    ))
}

#[cfg(test)]
mod diagnostics_tests {
    use super::*;
    #[test]
    fn malformed_portal_results_are_not_interpreted_as_success() {
        assert_eq!(jsonp(r#"callback({"result":1});"#).unwrap()["result"], 1);
        for s in [
            "callback(1);alert(true)",
            "login",
            "<html>success</html>",
            "callback({}) extra",
        ] {
            assert!(jsonp(s).is_err())
        }
    }
    #[test]
    fn unverified_networks_do_not_trigger_authentication() {
        for (error, code) in [
            (Error::remote(), "request_failed"),
            (
                Error::new(504, "portal_timeout", "timeout"),
                "portal_timeout",
            ),
            (Error::new(502, "dns_failed", "dns"), "dns_failed"),
        ] {
            let mut data = json!({});
            Probe::Portal("campus", Err(error)).apply(&mut data);
            assert_eq!(data["state"], "unknown");
            assert_eq!(data["errorCode"], code);
            assert_eq!(data["verification"], "unknown");
        }
        let mut guest = json!({});
        Probe::Public("online").apply(&mut guest);
        assert!(guest.get("errorCode").is_none());
        assert_eq!(guest["verification"], "internet");
        let mut dorm = json!({});
        Probe::Portal("dorm", Ok(false)).apply(&mut dorm);
        assert_eq!(dorm["state"], "captive");
        assert_eq!(dorm["verification"], "portal");
    }
    #[test]
    fn timeouts_and_unknown_errors_do_not_become_password_or_dns_failures() {
        assert_eq!(dorm::message_code("认证服务器超时"), "portal_timeout");
        assert_eq!(dorm::message_code("密码错误"), "credential_rejected");
        assert_eq!(dorm::message_code("需修改密码"), "login_failed");
        assert_eq!(
            diagnostic("campus", &Error::remote())["code"],
            "request_failed"
        );
        let error = rejected(
            "campus",
            "login_failed",
            &json!({"msg":"并发设备限制 000123456 account pass123"}),
            "account",
            "pass123",
        );
        assert!(string(&error["message"]).starts_with("并发设备限制"));
        for value in ["000123456", "account", "pass123"] {
            assert!(!error.to_string().contains(value))
        }
    }
}
