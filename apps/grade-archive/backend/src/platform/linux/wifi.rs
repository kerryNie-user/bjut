use crate::{
    Error, Result, Value,
    network::wifi::{Wifi, environment, info},
    platform::{command, output, run},
};
use std::net::Ipv4Addr;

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
async fn device(wifi: bool) -> Result<String> {
    if let Ok(devices) = nm(&["-f", "DEVICE,TYPE,STATE", "device", "status"]).await {
        for line in devices.lines() {
            let mut fields = line.split(':');
            if let (Some(name), Some(kind), Some(status)) =
                (fields.next(), fields.next(), fields.next())
                && status.starts_with("connected")
                && (kind == "wifi" || !wifi && kind == "ethernet")
            {
                return Ok(name.into());
            }
        }
    }
    if wifi {
        return Err(Error::remote());
    }
    let data: Value =
        serde_json::from_str(&run("ip", &["-j", "-4", "route", "show", "default"], 5).await?)?;
    data[0]["dev"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(Error::remote)
}
pub async fn interface(wifi: bool) -> Result<(Ipv4Addr, Vec<Ipv4Addr>)> {
    let dev = device(wifi).await?;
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
        .find_map(|a| a["local"].as_str()?.parse().ok())
        .ok_or_else(Error::remote)?;
    let mut dns = nm(&["-g", "IP4.DNS", "device", "show", &dev])
        .await
        .unwrap_or_default()
        .lines()
        .filter_map(|v| v.trim().parse::<Ipv4Addr>().ok())
        .collect::<Vec<_>>();
    if dns.is_empty() {
        for file in ["/run/systemd/resolve/resolv.conf", "/etc/resolv.conf"] {
            let text = std::fs::read_to_string(file).unwrap_or_default();
            dns.extend(
                text.lines()
                    .filter_map(|line| {
                        line.strip_prefix("nameserver ")?
                            .trim()
                            .parse::<Ipv4Addr>()
                            .ok()
                    })
                    .filter(|addr| !addr.is_loopback()),
            );
            if !dns.is_empty() {
                break;
            }
        }
    }
    Ok((local, dns))
}

#[test]
fn campus_candidates_only() {
    assert_eq!(
        best("99:other\n50:bjut_wifi\n62:bjut-sushe-test"),
        Some("bjut-sushe-test")
    );
}

pub async fn traffic() -> Result<(String, u64, u64)> {
    let dev = device(true).await?;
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
