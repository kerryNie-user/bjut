use super::{Account, Item, billing, invalid, report, unavailable};
use crate::webvpn::Client;
use crate::{
    App, Error, Result, Value, accounts::Service, error::Input, json, now, transport::string,
};
use axum::{Json, extract::State};
use std::{
    net::{IpAddr, Ipv6Addr},
    sync::Arc,
    time::Instant,
};

impl Account {
    // Only a dashboard verified against the saved account may supply a session.
    pub(super) async fn login_self_service(
        self: &Arc<Self>,
        app: &App,
        refresh: bool,
    ) -> Result<(Client, Value)> {
        if self.service != Service::Network {
            return Err(Error::internal());
        }
        self.check(app)?;
        let mut slot = self.self_service.lock().await;
        if let Some((stamp, client)) = &*slot
            && stamp.elapsed().as_secs() < 60
            && (!refresh || client.is_err() && stamp.elapsed().as_secs() < 15)
        {
            return client.clone().map(|c| (c, Value::Null));
        }
        let pw = Service::Network
            .vault()
            .read(&self.name)
            .await
            .map_err(|_| Service::Network.missing())?;
        self.check(app)?;
        let result = billing::login(app, &self.name, &pw).await;
        self.check(app)?;
        let stamp = Instant::now();
        // Billing and device reads share one sign-in, including a temporary outage.
        *slot = Some((
            stamp,
            result.as_ref().map(|p| p.0.clone()).map_err(Clone::clone),
        ));
        self.expire(Item::SelfService, stamp);
        result
    }
}

fn mac_address(v: &Value) -> Option<String> {
    let raw = v.as_str()?.trim();
    let valid = match raw.len() {
        12 => true,
        14 => raw.split('.').all(|s| s.len() == 4),
        17 => [':', '-']
            .into_iter()
            .any(|sep| raw.split(sep).all(|s| s.len() == 2)),
        _ => false,
    };
    if !valid {
        return None;
    }
    let digits = raw.replace([':', '-', '.'], "").to_ascii_uppercase();
    if digits.len() != 12 || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(
        (0..12)
            .step_by(2)
            .map(|i| &digits[i..i + 2])
            .collect::<Vec<_>>()
            .join(":"),
    )
}
fn rows(data: &Value) -> Result<&Vec<Value>> {
    data.as_array()
        .or_else(|| data["rows"].as_array())
        .ok_or_else(unavailable)
}

fn token(row: &Value, binding: &str) -> Option<String> {
    let session = string(&row["sessionId"]);
    let ip = string(&row["ip"]);
    if session.is_empty()
        || session.len() > 256
        || string(&row["loginTime"]).is_empty()
        || (!ip.is_empty() && ip.parse::<IpAddr>().is_err())
        || (mac_address(&row["mac"]).is_none() && ip.is_empty())
    {
        return None;
    }
    Some(crate::digest(
        json!([
            binding,
            session,
            ip,
            row["mac"],
            row["loginTime"],
            row["ipv6"],
            row["brasid"]
        ])
        .to_string(),
    ))
}

fn parse(data: &Value, binding: &str) -> Result<Value> {
    let entries = rows(data)?;
    let devices = entries
        .iter()
        .map(|row| {
            let since = string(&row["loginTime"]);
            let stamp = chrono::NaiveDateTime::parse_from_str(&since, "%Y-%m-%d %H:%M:%S")
                .map_err(|_| unavailable())?;
            let counter = |key: &str| string(&row[key]).parse::<u64>().ok();
            // 自助服务的在线列表以 KB 返回上、下行计数，网页两者相加后除以 1024。
            let mb = counter("downFlow")
                .zip(counter("upFlow"))
                .map(|(a, b)| a.saturating_add(b) as f64 / 1024.);
            let ipv6 = string(&row["ipv6"])
                .parse::<Ipv6Addr>()
                .ok()
                .map(IpAddr::V6);
            let address = string(&row["ip"]).parse::<IpAddr>().ok().or(ipv6);
            let mut public = json!({
                "since":stamp.format("%Y-%m-%d %H:%M").to_string(),
                "address":address,
                "ipv6":ipv6.filter(|ip| Some(*ip) != address),
                "mac":mac_address(&row["mac"]),
                "usageMb":mb
            });
            if let Some(key) = token(row, binding) {
                public["key"] = key.into();
            }
            Ok(public)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"devices":devices,"checkedAt":now()}))
}

const DASH: &str = "https://jfself.bjut.edu.cn/Self/dashboard";

async fn fetch(c: &Client) -> Result<Value> {
    let reply = c
        .send(
            c.get(format!("{DASH}/getOnlineList"))
                .header("x-requested-with", "XMLHttpRequest")
                .header("referer", DASH),
        )
        .await?;
    Ok(reply.error_for_status()?.json().await?)
}
async fn list(c: &Client, binding: &str) -> Result<Value> {
    let data = fetch(c).await?;
    parse(&data, binding)
}

pub(super) async fn view(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let force = super::refresh(&body)?;
    let account = app.campus.account(&app, Service::Network)?;
    let _guard = account.servicing.lock().await;
    let mut devices = account.devices.lock().await;
    account.check(&app)?;
    if !force
        && let Some((at, value)) = &*devices
        && at.elapsed().as_secs() < 60
    {
        return Ok(Json(value.clone()));
    }
    let (client, _) = account
        .login_self_service(&app, false)
        .await
        .map_err(report)?;
    account.check(&app)?;
    let result = list(&client, &account.binding).await;
    if result.is_err() {
        account.self_service.lock().await.take();
    }
    account.check(&app)?;
    let value = result.map_err(report)?;
    let at = Instant::now();
    *devices = Some((at, value.clone()));
    account.expire(Item::Devices, at);
    Ok(Json(value))
}

pub(super) async fn disconnect(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let key = super::item(&v, "key", 64)?;
    if !re!(r"^[a-f0-9]{64}$").is_match(key) || v != json!({"key":key,"confirm":true}) {
        return Err(invalid());
    }
    let _network = app
        .network_login
        .try_lock()
        .map_err(|_| Error::conflict("校园网正在处理其他操作，请稍后重试"))?;
    let a = app.campus.account(&app, Service::Network)?;
    let _guard = a
        .servicing
        .try_lock()
        .map_err(|_| Error::conflict("正在操作网络服务，请稍后再试"))?;
    let (c, _) = a.login_self_service(&app, false).await.map_err(report)?;
    a.devices.lock().await.take();
    let before = fetch(&c).await.map_err(report)?;
    let mut matches = rows(&before)?
        .iter()
        .filter(|row| token(row, &a.binding).as_deref() == Some(key));
    let Some(device) = matches.next().filter(|_| matches.next().is_none()) else {
        return Err(Error::conflict("该设备的登录状态已变化，请刷新列表"));
    };
    let session = string(&device["sessionId"]);
    a.check(&app)?;
    // Only this JFSELF call changes state. Even a lost reply must never cause a second logoff.
    let request = c
        .get(format!("{DASH}/tooffline"))
        .header("x-requested-with", "XMLHttpRequest")
        .header("referer", DASH)
        .header("cache-control", "no-store")
        .query(&[
            ("sessionid", session.as_str()),
            ("ip", &string(&device["ip"])),
            ("mac", &string(&device["mac"])),
        ]);
    let reply = c.send(request).await;
    let refused = match reply {
        Ok(r) if r.status().is_success() => {
            r.json::<Value>().await.is_ok_and(|v| v["success"] == false)
        }
        _ => false,
    };
    let uncertain = || {
        Error::new(
            502,
            "DEVICE_UNVERIFIED",
            "暂未确认设备是否下线，请刷新设备列表",
        )
    };
    let after = fetch(&c).await.map_err(|_| uncertain())?;
    a.check(&app)?;
    if rows(&after)
        .map_err(|_| uncertain())?
        .iter()
        .any(|r| string(&r["sessionId"]) == session)
    {
        return Err(if refused {
            Error::conflict("设备未能下线")
        } else {
            uncertain()
        });
    }
    Ok(Json(json!({"disconnected":true})))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn online_device_lists_both_addresses_without_account_or_session_fields() {
        let v = parse(
            &json!([{
                "loginTime":"2026-12-17 00:01:02", "hostName":"private", "userId":"private",
                "sessionId":"private", "mac":"02-00-00-aa-bc-de", "ip":"192.0.2.17",
                "ipv6":"2001:db8:1234:5678:90ab:cdef:1234:5678", "upFlow":"512", "downFlow":1024
            }]),
            "scope",
        )
        .unwrap();
        let mut v = v;
        let key = v["devices"][0]
            .as_object_mut()
            .unwrap()
            .remove("key")
            .unwrap();
        assert_eq!(key.as_str().unwrap().len(), 64);
        assert_eq!(
            v["devices"],
            json!([{
                "since":"2026-12-17 00:01", "usageMb":1.5, "mac":"02:00:00:AA:BC:DE",
                "address":"192.0.2.17", "ipv6":"2001:db8:1234:5678:90ab:cdef:1234:5678"
            }])
        );
        assert!(!v.to_string().contains("private"));
    }
    #[test]
    fn device_key_is_bound_to_session_not_traffic() {
        let mut v = json!({"sessionId":"s","ip":"192.0.2.1","loginTime":"m","downFlow":0});
        let first = token(&v, "a").unwrap();
        v["downFlow"] = 200.into();
        assert_eq!(token(&v, "a").unwrap(), first);
        assert_ne!(token(&v, "b").unwrap(), first);
        v["sessionId"] = "n".into();
        assert_ne!(token(&v, "a").unwrap(), first);
        v["sessionId"] = Value::Null;
        assert!(token(&v, "a").is_none());
    }
    #[test]
    fn missing_duplicate_and_invalid_addresses_do_not_hide_other_devices() {
        let devices = parse(&json!({"rows":[
            {"loginTime":"2026-12-17 00:01:02","mac":"0200.00aa.bccd","ip":"invalid","ipv6":"2001:db8::2"},
            {"loginTime":"2026-12-17 00:01:02","mac":"020000aabccd","ip":"2001:db8::2","ipv6":"2001:0db8::2"},
            {"loginTime":"2026-12-17 00:01:02","mac":"02:00-00-AA-BB-CC","ip":"192.0.2.256","ipv6":"private"}
        ]}), "scope").unwrap();
        for i in [0, 1] {
            assert_eq!(devices["devices"][i]["mac"], "02:00:00:AA:BC:CD");
            assert_eq!(devices["devices"][i]["address"], "2001:db8::2");
            assert!(devices["devices"][i]["ipv6"].is_null());
        }
        let unknown = &devices["devices"][2];
        assert!(
            unknown["mac"].is_null() && unknown["address"].is_null() && unknown["ipv6"].is_null()
        );
        assert!(parse(&json!({"error":1}), "scope").is_err());
    }
}
