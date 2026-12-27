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
pub async fn body(mut r: Response) -> Result<String> {
    let content = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let mut data = Vec::new();
    while let Some(bytes) = r.chunk().await? {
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
            .await?
            .error_for_status()?,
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
async fn probe() -> (&'static str, &'static str, bool) {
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
    let (fallback, verified) = tokio::select! {
        biased;
        result=&mut generic=>{
            if result.1!="unknown"{(result,None)}else{(result,physical.await.ok())}
        },
        result=&mut physical=>match result{
            Ok(up)=>return (if up{"online"}else{"captive"},"campus",true),
            Err(_)=>(generic.await,None)
        }
    };
    if let Some(up) = verified {
        return (if up { "online" } else { "captive" }, "campus", true);
    }
    if fallback.1 != "unknown"
        && let Ok(up) = online(fallback.1).await
    {
        return (if up { "online" } else { "captive" }, fallback.1, true);
    }
    (fallback.0, fallback.1, false)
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
    let (state, env, verified) = if env != "unknown" {
        match online(env).await {
            Ok(up) => (if up { "online" } else { "captive" }, env, true),
            Err(e) if e.code == "REMOTE_REQUEST_FAILED" => ("captive", env, false),
            Err(e) => return Err(e),
        }
    } else if cfg!(any(target_os = "macos", windows)) {
        probe().await
    } else {
        ("unknown", "unknown", false)
    };
    v["state"] = state.into();
    v["environment"] = env.into();
    v["portalUrl"] = match env {
        "campus" => CAMPUS.into(),
        "dorm" => DORM.into(),
        _ => Value::Null,
    };
    v["verification"] = if verified {
        "portal"
    } else if state == "online" && env == "unknown" {
        "internet"
    } else {
        "unknown"
    }
    .into();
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
        "setup_required" => "请先保存账号和密码。",
        "portal_not_found" => "未发现可识别的北工大认证门户。",
        "credential_rejected" => "账号或密码错误。",
        "login_failed" => "认证失败，请稍后重试。",
        "verification_failed" => "认证请求已提交，但联网复核未通过。",
        "account_suffix_mismatch" => "账号后缀与当前宿舍门户不一致，请使用学号或匹配的完整账号。",
        "unsupported_login_method" => "当前宿舍门户认证方式尚不支持。",
        "portal_busy" => "宿舍认证服务繁忙，请稍后重试。",
        "portal_timeout" => "宿舍认证服务响应超时，请稍后重试。",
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
            let code = if re!(r"(?i)密码|password|auth").is_match(&string(&reply["msg"])) {
                "credential_rejected"
            } else {
                "login_failed"
            };
            return Ok(failure(env, code));
        }
        (
            online(env).await.unwrap_or(false),
            json!({"environment":"campus","portalUrl":CAMPUS}),
        )
    } else if env == "dorm" {
        let ctx = dorm::bootstrap().await?;
        if let Some(code) = dorm::login(&ctx, name, password).await? {
            return Ok(failure(env, code));
        }
        (
            dorm::online(&ctx).await.unwrap_or(false),
            json!({"environment":"dorm","context":ctx}),
        )
    } else {
        return Ok(failure(env, "portal_not_found"));
    };
    if !verified {
        return Ok(failure(env, "verification_failed"));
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
