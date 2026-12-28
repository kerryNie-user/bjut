use super::{Account, Item, billing, invalid, report, unavailable};
use crate::{App, Error, Result, Value, error::Input, json, now, platform, transport::string};
use axum::{Json, extract::State};
use reqwest::Client;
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
        let mut slot = self.self_service.lock().await;
        if !refresh
            && let Some((stamp, client)) = &*slot
            && stamp.elapsed().as_secs() < 60
        {
            return Ok((client.clone(), Value::Null));
        }
        let pw = platform::read(&self.name)
            .await
            .map_err(|_| Error::missing())?;
        self.check(app)?;
        let pair = billing::login(&self.name, &pw).await?;
        self.check(app)?;
        let stamp = Instant::now();
        *slot = Some((stamp, pair.0.clone()));
        self.expire(Item::SelfService, stamp);
        Ok(pair)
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
fn parse(data: &Value) -> Result<Value> {
    let entries = data
        .as_array()
        .or_else(|| data["rows"].as_array())
        .ok_or_else(unavailable)?;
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
            Ok(json!({
                "since":stamp.format("%Y-%m-%d %H:%M").to_string(),
                "address":address,
                "ipv6":ipv6.filter(|ip| Some(*ip) != address),
                "mac":mac_address(&row["mac"]),
                "usageMb":mb
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"devices":devices,"checkedAt":now()}))
}

async fn fetch(client: Client) -> Result<Value> {
    let data = client
        .get("https://jfself.bjut.edu.cn/Self/dashboard/getOnlineList")
        .header("x-requested-with", "XMLHttpRequest")
        .header("referer", "https://jfself.bjut.edu.cn/Self/dashboard")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    parse(&data)
}

pub(super) async fn view(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    if body != json!({}) {
        return Err(invalid());
    }
    let account = app.campus.account(&app)?;
    let (client, _) = account
        .login_self_service(&app, false)
        .await
        .map_err(report)?;
    account.check(&app)?;
    let result = fetch(client).await;
    if result.is_err() {
        account.self_service.lock().await.take();
    }
    account.check(&app)?;
    result.map(Json).map_err(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn online_device_lists_both_addresses_without_account_or_session_fields() {
        let v = parse(&json!([{
            "loginTime":"2026-12-17 00:01:02", "hostName":"private", "userId":"private",
            "sessionId":"private", "mac":"02-00-00-aa-bc-de", "ip":"192.0.2.17",
            "ipv6":"2001:db8:1234:5678:90ab:cdef:1234:5678", "upFlow":"512", "downFlow":1024
        }]))
        .unwrap();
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
    fn missing_duplicate_and_invalid_addresses_do_not_hide_other_devices() {
        let devices = parse(&json!({"rows":[
            {"loginTime":"2026-12-17 00:01:02","mac":"0200.00aa.bccd","ip":"invalid","ipv6":"2001:db8::2"},
            {"loginTime":"2026-12-17 00:01:02","mac":"020000aabccd","ip":"2001:db8::2","ipv6":"2001:0db8::2"},
            {"loginTime":"2026-12-17 00:01:02","mac":"02:00-00-AA-BB-CC","ip":"192.0.2.256","ipv6":"private"}
        ]})).unwrap();
        for i in [0, 1] {
            assert_eq!(devices["devices"][i]["mac"], "02:00:00:AA:BC:CD");
            assert_eq!(devices["devices"][i]["address"], "2001:db8::2");
            assert!(devices["devices"][i]["ipv6"].is_null());
        }
        let unknown = &devices["devices"][2];
        assert!(
            unknown["mac"].is_null() && unknown["address"].is_null() && unknown["ipv6"].is_null()
        );
        assert!(parse(&json!({"error":1})).is_err());
    }
}
