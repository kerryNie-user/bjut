use super::portal::{DORM, Direct, body, http_error, jsonp, rejected, token};
use crate::{
    Error, Result, Value, json,
    transport::{number, string},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::net::Ipv4Addr;
use url::Url;

fn addr(s: &str) -> Result<Ipv4Addr> {
    s.parse().map_err(|_| Error::parse())
}
fn mac(s: &str) -> Result<String> {
    let s = s.replace([':', '-'], "").to_ascii_lowercase();
    if s.len() != 12 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::parse());
    }
    Ok(s)
}
fn landing(source: &str, link: &Url) -> Result<Value> {
    let query = |names: &[&str]| {
        names.iter().find_map(|key| {
            link.query_pairs()
                .find(|(k, v)| k == *key && !v.is_empty())
                .map(|(_, v)| v.trim().to_owned())
        })
    };
    let capture = |re: &regex::Regex| re.captures(source).map(|m| m[1].trim().to_string());
    let ip = query(&[
        "ip",
        "wlanuserip",
        "userip",
        "user-ip",
        "client_ip",
        "UserIP",
        "uip",
        "station_ip",
    ])
    .or_else(|| capture(re!(r#"(?i)v46ip\s*=\s*['"]\s*([0-9.]+)\s*['"]"#)))
    .or_else(|| capture(re!(r#"(?i)ss5\s*=\s*['"]\s*([0-9.]+)\s*['"]"#)))
    .ok_or_else(Error::parse)?;
    let ip = addr(&ip)?;
    let client_mac = query(&[
        "mac",
        "usermac",
        "user-mac",
        "wlanusermac",
        "umac",
        "client_mac",
        "station_mac",
    ])
    .or_else(|| capture(re!(r#"(?i)ss4\s*=\s*['"]([0-9a-f:-]+)['"]"#)))
    .unwrap_or_else(|| "000000000000".into());
    let port = capture(re!(r#"(?i)authloginport\s*=\s*['"]?([0-9]+)"#))
        .unwrap_or_else(|| "801".into())
        .parse::<std::num::NonZeroU16>()
        .map_err(|_| Error::parse())?;
    let vlan = query(&["vlan", "vlanid"])
        .or_else(|| capture(re!(r#"(?i)vlanid\s*=\s*['"]?([0-9]+)"#)))
        .unwrap_or_else(|| "0".into());
    let origin = link.origin().ascii_serialization();
    Ok(
        json!({"origin":origin,"landingUrl":format!("{origin}{}",link.path()),"hostname":link.host_str(),
        "eportalBase":format!("{origin}:{port}"),"clientIp":ip.to_string(),"clientIpv6":query(&["UserV6IP"]).unwrap_or_default(),
        "vlan":vlan,"mac":mac(&client_mac)?,"acIp":query(&["wlanacip","acip","switchip","nasip","nas-ip"]).unwrap_or_default(),
        "acName":query(&["wlanacname","sysname","nasname","nas-name"]).unwrap_or_default(),
        "apMac":mac(query(&["apmac","ap_mac"]).as_deref().unwrap_or("000000000000"))?,
        "gatewayId":mac(query(&["gw_id","gw_mac"]).as_deref().unwrap_or("000000000000"))?,
        "ssid":query(&["ssid","essid"]).unwrap_or_default(),"areaId":query(&["areaID"]).unwrap_or_default()}),
    )
}
async fn get(link: &Direct, url: Url, ip: Option<&str>) -> Result<String> {
    if url.scheme() != "http"
        || url.host_str() != Url::parse(DORM)?.host_str()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(Error::parse());
    }
    let response = link.portal(url, ip.map(addr).transpose()?).await?;
    body(response.error_for_status().map_err(http_error)?).await
}
async fn request(
    link: &Direct,
    base: &Value,
    path: &str,
    fields: Value,
    ip: &Value,
) -> Result<Value> {
    let mut url = Url::parse(&string(base))?.join(path)?;
    url.query_pairs_mut()
        .append_pair("callback", &format!("bjut{}", token()));
    for (k, v) in fields.as_object().ok_or_else(Error::parse)? {
        url.query_pairs_mut().append_pair(k, &string(v));
    }
    url.query_pairs_mut()
        .append_pair("v", &token())
        .append_pair("lang", "zh");
    jsonp(&get(link, url, ip.as_str()).await?)
}
pub async fn bootstrap(link: &Direct) -> Result<Value> {
    let url = Url::parse(DORM)?;
    let html = get(link, url.clone(), None).await?;
    let mut ctx = landing(&html, &url)?;
    let encoded = |key: &str| STANDARD.encode(string(&ctx[key]));
    let request_fields = json!({"program_index":"","wlan_vlan_id":ctx["vlan"],"wlan_user_ip":encoded("clientIp"),
        "wlan_user_ipv6":encoded("clientIpv6"),"wlan_user_ssid":ctx["ssid"],"wlan_user_areaid":ctx["areaId"],
        "wlan_ac_ip":encoded("acIp"),"wlan_ap_mac":ctx["apMac"],"gw_id":ctx["gatewayId"],"jsVersion":"4.X"});
    let (config, js) = tokio::join!(
        request(
            link,
            &ctx["eportalBase"],
            "/eportal/portal/page/loadConfig",
            request_fields,
            &ctx["clientIp"]
        ),
        get(link, url.join("/a40.js")?, None)
    );
    let config = config?;
    let data = &config["data"];
    if string(&config["code"]) != "1" || !data.is_object() {
        return Err(Error::parse());
    }
    if let Some(v) = data.get("account_suffix")
        && !v.is_string()
    {
        return Err(Error::parse());
    }
    if !string(&data["ep_http_port"]).is_empty() {
        let port = string(&data["ep_http_port"])
            .parse::<std::num::NonZeroU16>()
            .map_err(|_| Error::parse())?;
        ctx["eportalBase"] = format!("{}:{port}", string(&ctx["origin"])).into()
    }
    ctx["suffix"] = string(&data["account_suffix"]).into();
    for (k, dest) in [
        ("login_method", "loginMethod"),
        ("account_prefix", "accountPrefix"),
        ("custom_perceive", "customPerceive"),
        ("check_online_method", "checkOnlineMethod"),
    ] {
        let val = if data[k].is_null() || data[k] == "" {
            0
        } else {
            number(&data[k])?
        };
        if k != "login_method" && val > 1 {
            return Err(Error::parse());
        }
        ctx[dest] = if k == "login_method" {
            val.to_string().into()
        } else {
            val.into()
        };
    }
    ctx["jsVersion"] = re!(r#"(?i)jsVersion\s*=\s*['"]([^'"]+)['"]"#)
        .captures(&js.unwrap_or_default())
        .map(|m| m[1].to_string())
        .unwrap_or_else(|| "4.2.1".into())
        .into();
    Ok(ctx)
}
pub async fn online(link: &Direct, c: &Value) -> Result<bool> {
    let r = if c["checkOnlineMethod"] == 1 {
        let numeric = u32::from(addr(&string(&c["clientIp"]))?);
        request(link, &c["eportalBase"],"/eportal/portal/online_list",json!({"user_account":"","user_password":"","wlan_user_mac":string(&c["mac"]).to_uppercase(),"wlan_user_ip":numeric,"curr_user_ip":numeric,"jsVersion":c["jsVersion"]}),&c["clientIp"]).await?
    } else {
        request(
            link,
            &c["origin"],
            "/drcom/chkstatus",
            json!({"jsVersion":c["jsVersion"]}),
            &c["clientIp"],
        )
        .await?
    };
    match string(&r["result"]).as_str() {
        "1" | "ok" => Ok(true),
        "0" => Ok(false),
        _ => Err(Error::parse()),
    }
}
fn outcome(r: &Value) -> Option<&'static str> {
    if matches!(string(&r["result"]).as_str(), "1" | "ok") {
        return None;
    }
    match string(&r["ret_code"]).as_str() {
        "2" => return None,
        "3" => return Some("portal_busy"),
        "6" | "8" | "10" => return Some("portal_timeout"),
        _ => (),
    }
    Some(message_code(&string(&r["msg"])))
}
pub(super) fn message_code(msg: &str) -> &'static str {
    if re!(r"(?i)超时|\b(timeout|timed\s+out)\b").is_match(msg) {
        return "portal_timeout";
    }
    if re!(r"(?i)繁忙|系统忙|\bbusy\b").is_match(msg) {
        return "portal_busy";
    }
    if !re!(r"(?i)锁定|冻结|过期|首次|修改密码|策略|权限|绑定|policy|expired|locked|bind").is_match(msg)&&
        re!(r"(?i)(账号|帐号|账户|用户名|用户)((或|和|/)密码)?(错误|不正确|不存在)|(密码|口令)(错误|不正确|不匹配|校验失败)|(invalid|incorrect|wrong)\s+((username|user|account)\s*(or|and|/)\s*)?(password|credentials|username)|(username|user|account)\s+(not\s+found|does\s+not\s+exist)|password\s+(incorrect|invalid|mismatch)").is_match(msg){return "credential_rejected"}
    "login_failed"
}
pub async fn login(link: &Direct, c: &Value, user: &str, password: &str) -> Result<Option<Value>> {
    if c["loginMethod"] != "1" {
        return Ok(Some(super::portal::failure(
            "dorm",
            "unsupported_login_method",
        )));
    }
    let suffix = string(&c["suffix"]);
    if let Some(i) = user.find('@')
        && user[i..] != suffix
    {
        return Ok(Some(super::portal::failure(
            "dorm",
            "account_suffix_mismatch",
        )));
    }
    let prefix = if c["accountPrefix"] == 1 {
        if c["customPerceive"] == 1 {
            ",b,"
        } else {
            ",0,"
        }
    } else {
        ""
    };
    let account = format!(
        "{prefix}{user}{}",
        if user.contains('@') { "" } else { &suffix }
    );
    let data = json!({
        "login_method": c["loginMethod"],
        "user_account": account,
        "user_password": password,
        "wlan_user_ip": c["clientIp"],
        "wlan_user_ipv6": c["clientIpv6"],
        "wlan_user_mac": c["mac"],
        "wlan_ac_ip": c["acIp"],
        "wlan_ac_name": c["acName"],
        "jsVersion": c["jsVersion"],
        "terminal_type": 1
    });
    let reply = request(
        link,
        &c["eportalBase"],
        "/eportal/portal/login",
        data,
        &c["clientIp"],
    )
    .await?;
    Ok(outcome(&reply).map(|code| rejected("dorm", code, &reply, user, password)))
}

#[test]
fn network_contract_shared_with_the_standalone_tool() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../tests/fixtures/network.json")).unwrap();
    for pair in fixture["ssid"].as_array().unwrap() {
        assert_eq!(
            super::Environment::from_ssid(pair[0].as_str()).as_str(),
            pair[1]
        );
    }
    for pair in fixture["jsonp"].as_array().unwrap() {
        let parsed = jsonp(pair[0].as_str().unwrap());
        if pair[1].is_null() {
            assert!(parsed.is_err())
        } else {
            assert_eq!(parsed.unwrap(), pair[1]);
        }
    }
    let v = &fixture["landing"];
    let ctx = landing(
        v["html"].as_str().unwrap(),
        &Url::parse(v["url"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    for (key, expected) in v["expected"].as_object().unwrap() {
        assert_eq!(ctx[key], *expected);
    }
    assert!(!ctx.to_string().contains("excluded"));
}
