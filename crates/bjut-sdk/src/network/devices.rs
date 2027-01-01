use super::{NetworkSession, unavailable};
use crate::{
    Error, Result, Value, json,
    transport::{Channel as Client, string},
};
use std::net::{IpAddr, Ipv6Addr};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub since: String,
    pub address: Option<IpAddr>,
    pub ipv6: Option<IpAddr>,
    pub mac: Option<String>,
    pub usage_mb: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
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

fn parse(data: &Value, binding: &str) -> Result<Vec<Device>> {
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
            Ok(Device {
                since: stamp.format("%Y-%m-%d %H:%M").to_string(),
                address,
                ipv6: ipv6.filter(|ip| Some(*ip) != address),
                mac: mac_address(&row["mac"]),
                usage_mb: mb,
                key: token(row, binding),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(devices)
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

impl NetworkSession {
    pub async fn devices(&self) -> Result<Vec<Device>> {
        self.scope.check()?;
        let data = fetch(&self.http).await?;
        self.scope.check()?;
        parse(&data, &self.binding)
    }

    /// Resolve one opaque key against the latest list. A missing or ambiguous
    /// match never causes a logoff. Re-read to reconcile a lost response.
    pub async fn disconnect(&self, key: &str) -> Result<()> {
        if !re!(r"^[a-f0-9]{64}$").is_match(key) {
            return Err(Error::invalid("设备标识无效"));
        }
        let _mutation = self
            .scope
            .0
            .mutation
            .try_lock()
            .map_err(|_| Error::conflict("网络服务正在办理其他操作"))?;
        self.scope.check()?;
        let c = &self.http;
        let before = fetch(c).await?;
        let mut matches = rows(&before)?
            .iter()
            .filter(|row| token(row, &self.binding).as_deref() == Some(key));
        let Some(device) = matches.next().filter(|_| matches.next().is_none()) else {
            return Err(Error::conflict("该设备的登录状态已变化，请刷新列表"));
        };
        let session = string(&device["sessionId"]);
        self.scope.check()?;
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
        // A revoked session must not perform another read. The preceding
        // logoff may already have reached the server.
        self.scope.check().map_err(|_| uncertain())?;
        let after = fetch(c).await.map_err(|_| uncertain())?;
        self.scope.check().map_err(|_| uncertain())?;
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
        Ok(())
    }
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
        let mut v = json!({"devices":v});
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
        let devices = json!({"devices":devices});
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
