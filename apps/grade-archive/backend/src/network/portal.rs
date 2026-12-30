use super::{dorm, wifi};
use crate::{
    Error, Result, Value, json, platform,
    transport::{self, string},
};
use futures_util::{StreamExt, stream::FuturesUnordered};
use reqwest::Response;
use std::io::Read;
use url::Url;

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
async fn campus(credentials: Option<(&str, &str)>) -> Result<Value> {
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
    let client = transport::direct(transport::client(5)?, &url, true)
        .await?
        .build()?;
    let raw = body(
        client
            .get(url)
            .header("user-agent", "BJUTNetwork/0.1")
            .send()
            .await
            .map_err(http_error)?
            .error_for_status()
            .map_err(http_error)?,
    )
    .await?;
    jsonp(&raw)
}
async fn online(env: &str) -> Result<bool> {
    if env == "dorm" {
        let ctx = dorm::bootstrap().await?;
        return dorm::online(&ctx).await;
    }
    let reply = campus(None).await?;
    match reply["result"].as_i64() {
        Some(1) => Ok(true),
        Some(0) => Ok(false),
        _ => Err(Error::parse()),
    }
}
async fn generic(url: &str) -> Result<(&'static str, &'static str)> {
    let response = transport::client(5)?.build()?.get(url).send().await?;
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
async fn probe() -> Probe {
    let generic = async {
        let mut tasks = FuturesUnordered::new();
        for link in [
            "http://connectivitycheck.gstatic.com/generate_204",
            "http://captive.apple.com/hotspot-detect.html",
        ] {
            tasks.push(self::generic(link))
        }
        while let Some(result) = tasks.next().await {
            if let Ok(value) = result {
                return value;
            }
        }
        ("unknown", "unknown")
    };
    let physical = online("campus");
    tokio::pin!(physical, generic);
    let (fallback, campus) = tokio::select! {
        biased;
        result = &mut generic => {
            if result.1 == "dorm" {
                return Probe::Portal("dorm", online("dorm").await);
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
        "dorm" => Probe::Portal("dorm", online("dorm").await),
        "campus" => Probe::Portal("campus", campus),
        // A public hotspot has no obligation to resolve campus domains.
        _ if campus.is_err() => Probe::Public(fallback.0),
        _ => Probe::Portal("campus", campus),
    }
}
pub async fn detect(configured: bool, partial: impl FnOnce(Value)) -> Result<Value> {
    let wifi = wifi::current().await?;
    let env = wifi::environment(wifi.ssid.as_deref());
    let mut v = serde_json::to_value(&wifi)?;
    v["configured"] = configured.into();
    v["environment"] = env.into();
    v["state"] = "unknown".into();
    v["verification"] = "unknown".into();
    partial(v.clone());
    let observation = if env != "unknown" {
        Probe::Portal(env, online(env).await)
    } else {
        probe().await
    };
    observation.apply(&mut v);
    Ok(v)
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
        "auto_paused" => "自动联网已暂停。",
        "setup_required" => "请在设置中保存校园网账号和密码。",
        "portal_not_found" => "未发现可识别的北工大认证门户。",
        "credential_rejected" => "账号或密码错误。",
        "login_failed" => "认证失败，请稍后重试。",
        "verification_failed" => "认证请求已提交，但联网复核未通过。",
        "account_suffix_mismatch" => "账号后缀与当前宿舍门户不一致，请使用学号或匹配的完整账号。",
        "unsupported_login_method" => "当前宿舍门户认证方式尚不支持。",
        "portal_busy" => "宿舍认证服务繁忙，请稍后重试。",
        "portal_timeout" => "认证服务响应超时。",
        "dns_failed" => "无法解析校园网认证域名。",
        "clash_restore_failed" => "Clash 原状态恢复失败，请检查 Clash 当前的模式和 TUN 状态。",
        "clash_prepare_failed" => "暂时无法通过 Clash 控制接口准备校园认证。",
        "clash_permission_denied" => "无法访问 Clash 控制接口，请检查本地服务权限。",
        "permission_denied" => "系统拒绝了网络操作，请检查运行程序的网络权限。",
        _ => "认证请求失败，请稍后重试。",
    };
    result(
        env,
        if env == "unknown" || code == "clash_restore_failed" {
            "unknown"
        } else {
            "captive"
        },
        false,
        msg,
        code,
    )
}
pub async fn authenticate(env: &str, name: &str, password: &str) -> Result<Value> {
    let (verified, saved) = if env == "campus" {
        let reply = campus(Some((name, password))).await?;
        if reply["result"] != 1 && reply["result"] != "ok" {
            let code = dorm::message_code(&string(&reply["msg"]));
            return Ok(rejected(env, code, &reply, name, password));
        }
        (
            online(env).await,
            json!({"environment":"campus","portalUrl":CAMPUS}),
        )
    } else if env == "dorm" {
        let ctx = dorm::bootstrap().await?;
        if let Some(reply) = dorm::login(&ctx, name, password).await? {
            return Ok(reply);
        }
        (
            dorm::online(&ctx).await,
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
    platform::atomic_write(
        &platform::data_dir("BJUT Network").join("state.json"),
        &serde_json::to_vec(&saved)?,
    )?;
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
