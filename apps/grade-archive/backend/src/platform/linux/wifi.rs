use crate::transport::Interface;
use crate::{
    Error, Result, Value,
    network::wifi::{Wifi, environment, info},
    platform::{command, output, run},
};

async fn nm(args: &[&str]) -> Result<String> {
    let result = output(
        command("/usr/bin/nmcli")
            .env("LC_ALL", "C.UTF-8")
            .args(["-t", "-e", "no"])
            .args(args),
        15,
    )
    .await?;
    if !result.status.success() {
        return Err(Error::remote());
    }
    Ok(String::from_utf8_lossy(&result.stdout).into_owned())
}
pub async fn current() -> Result<Wifi> {
    let Ok(raw) = nm(&[
        "-f",
        "IN-USE,SSID",
        "device",
        "wifi",
        "list",
        "--rescan",
        "no",
    ])
    .await
    else {
        return Ok(info("", None));
    };
    if let Some(name) = raw.lines().find_map(|l| l.strip_prefix("*:")) {
        Ok(info(name, Some(true)))
    } else {
        Ok(info("", Some(false)))
    }
}
pub async fn authorize() -> Result<()> {
    if current().await?.wifi_connected.is_some() {
        return Ok(());
    }
    Err(Error::invalid("请在系统网络设置中启用无线网络"))
}
fn best(raw: &str) -> Option<&str> {
    raw.lines()
        .filter_map(|line| {
            let (level, name) = line.split_once(':')?;
            if environment(Some(name)) == "unknown" {
                return None;
            }
            Some((level.parse::<u8>().ok()?, name))
        })
        .max_by_key(|(power, _)| *power)
        .map(|(_, name)| name)
}
pub async fn connect_preferred() -> Result<bool> {
    let scan = nm(&["-f", "SIGNAL,SSID", "device", "wifi", "list"]).await?;
    let Some(name) = best(&scan) else {
        return Ok(false);
    };
    nm(&["device", "wifi", "connect", name]).await?;
    Ok(true)
}
fn hardware(name: &str, wifi_only: bool) -> bool {
    if name.is_empty() || name.contains('/') || name.starts_with('.') {
        return false;
    }
    let path = std::path::Path::new("/sys/class/net").join(name);
    path.join("device").exists()
        && (!wifi_only || path.join("wireless").exists() || path.join("phy80211").exists())
}

async fn devices(wifi_only: bool) -> Result<Vec<String>> {
    // The default route may itself be virtual. Rank physical routes first,
    // then include connected NetworkManager devices without a default route.
    let routes = run("ip", &["-j", "-4", "route", "show", "default"], 4)
        .await
        .unwrap_or_default();
    let mut routes = serde_json::from_str::<Vec<Value>>(&routes).unwrap_or_default();
    routes.sort_by_key(|route| route["metric"].as_u64().unwrap_or(0));
    let mut devices: Vec<_> = routes
        .iter()
        .filter_map(|r| r["dev"].as_str())
        .filter(|name| hardware(name, wifi_only))
        .map(str::to_owned)
        .collect();
    if let Ok(raw) = nm(&["-f", "DEVICE,TYPE,STATE", "device", "status"]).await {
        for line in raw.lines() {
            let mut fields = line.split(':');
            if let (Some(name), Some(kind), Some(status)) =
                (fields.next(), fields.next(), fields.next())
                && status.starts_with("connected")
                && (kind == "wifi" || !wifi_only && kind == "ethernet")
                && hardware(name, false)
                && !devices.iter().any(|d| d == name)
            {
                devices.push(name.into());
            }
        }
    }
    Ok(devices)
}

async fn adapter(dev: String) -> Result<Interface> {
    let raw = run(
        "ip",
        &["-j", "-4", "addr", "show", "dev", &dev, "scope", "global"],
        5,
    )
    .await?;
    let data: Value = serde_json::from_str(&raw)?;
    let local = data[0]["addr_info"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["deprecated"] != true && a["tentative"] != true)
        .find_map(|a| a["local"].as_str()?.parse().ok())
        .ok_or_else(Error::remote)?;
    let mut dns: Vec<_> = nm(&["-g", "IP4.DNS", "device", "show", &dev])
        .await
        .unwrap_or_default()
        .lines()
        .filter_map(|v| v.trim().parse().ok())
        .collect();
    if dns.is_empty() {
        let names = run("resolvectl", &["dns", &dev], 3)
            .await
            .unwrap_or_default();
        dns.extend(
            names
                .split_whitespace()
                .filter_map(|v| v.parse::<std::net::Ipv4Addr>().ok()),
        );
    }
    Interface::new(&dev, local, dns).map_err(|_| Error::remote())
}
pub async fn interfaces(wifi_only: bool) -> Result<Vec<Interface>> {
    let devices = devices(wifi_only).await?;
    let results = futures_util::future::join_all(devices.into_iter().map(adapter)).await;
    Ok(results.into_iter().flatten().collect())
}

#[test]
fn campus_candidates_only() {
    assert_eq!(
        best("99:other\n50:bjut_wifi\n62:bjut-sushe-test"),
        Some("bjut-sushe-test")
    );
}

pub async fn traffic() -> Result<(String, u64, u64)> {
    let dev = devices(true)
        .await?
        .into_iter()
        .next()
        .ok_or_else(Error::remote)?;
    if !re!(r"^[a-zA-Z0-9][a-zA-Z0-9._-]*$").is_match(&dev) {
        return Err(Error::remote());
    }
    async fn value(dev: &str, key: &str) -> Result<u64> {
        tokio::fs::read_to_string(format!("/sys/class/net/{dev}/statistics/{key}_bytes"))
            .await?
            .trim()
            .parse()
            .map_err(|_| Error::remote())
    }
    let (rx, tx) = tokio::try_join!(value(&dev, "rx"), value(&dev, "tx"))?;
    Ok((dev, rx, tx))
}
