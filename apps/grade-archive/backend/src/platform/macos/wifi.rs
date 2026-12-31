use crate::{
    Error, Result, Value,
    network::wifi::{Wifi, environment, info},
    platform::{command, data_dir, run},
    transport::string,
};
use std::{path::PathBuf, time::Duration};
use tokio::time::{sleep, timeout};

use crate::transport::Interface;
async fn mac_wifi() -> Result<String> {
    let ports = run("/usr/sbin/networksetup", &["-listallhardwareports"], 5).await?;
    re!(r"Hardware Port: (?:Wi-Fi|AirPort)\r?\nDevice: (\S+)")
        .captures(&ports)
        .map(|v| v[1].to_string())
        .ok_or_else(Error::remote)
}
async fn default_device() -> Result<String> {
    let output = run("/sbin/route", &["-n", "get", "default"], 5).await?;
    re!(r"(?m)^\s*interface:\s*(\S+)\s*$")
        .captures(&output)
        .map(|v| v[1].to_string())
        .ok_or_else(Error::remote)
}
fn hardware(ports: &str, default: Option<&str>, wifi_only: bool) -> Vec<String> {
    let mut names = Vec::new();
    for port in
        re!(r"(?m)^Hardware Port: ([^\r\n]+)\r?\nDevice: (en[0-9]+)\s*$").captures_iter(ports)
    {
        let kind = &port[1];
        let wifi = matches!(kind, "Wi-Fi" | "AirPort");
        if !wifi && (wifi_only || re!(r"(?i)virtual|bridge|vpn|tunnel|vlan").is_match(kind)) {
            continue;
        }
        let name = port[2].to_owned();
        let rank = if Some(name.as_str()) == default {
            0
        } else if wifi {
            1
        } else {
            2
        };
        names.push((rank, name));
    }
    names.sort_by_key(|(rank, _)| *rank);
    names.into_iter().map(|(_, name)| name).collect()
}

async fn adapter(device: String) -> Option<Interface> {
    let ip_args = ["getifaddr", device.as_str()];
    let dns_args = ["getoption", device.as_str(), "domain_name_server"];
    let (ip, dns) = tokio::join!(
        run("/usr/sbin/ipconfig", &ip_args, 3),
        run("/usr/sbin/ipconfig", &dns_args, 3),
    );
    let local = ip.ok()?.trim().parse().ok()?;
    let servers = dns
        .unwrap_or_default()
        .split_whitespace()
        .filter_map(|a| a.trim_end_matches(',').parse().ok())
        .collect();
    Interface::new(&device, local, servers).ok()
}

pub async fn interfaces(wifi_only: bool) -> Result<Vec<Interface>> {
    let (ports, default) = tokio::join!(
        run("/usr/sbin/networksetup", &["-listallhardwareports"], 4),
        default_device(),
    );
    let devices = hardware(&ports?, default.ok().as_deref(), wifi_only);
    let results = futures_util::future::join_all(devices.into_iter().map(adapter)).await;
    Ok(results.into_iter().flatten().collect())
}

#[test]
fn physical_hardware_survives_a_tunnel_default_route() {
    let ports = "Hardware Port: Ethernet\nDevice: en1\nHardware Port: Wi-Fi\nDevice: en0\nHardware Port: VPN\nDevice: en4\nHardware Port: Thunderbolt Bridge\nDevice: bridge0\n";
    assert_eq!(hardware(ports, Some("utun4"), false), ["en0", "en1"]);
    assert_eq!(hardware(ports, Some("en1"), false), ["en1", "en0"]);
    assert_eq!(hardware(ports, Some("en1"), true), ["en0"]);
}

fn helper() -> PathBuf {
    data_dir("BJUT Network").join("BJUT Wi-Fi.app")
}
pub async fn authorize() -> Result<()> {
    // A short-lived --status process may still be running after the page gains focus.
    // Give the explicit settings window its own instance so its arguments are received.
    run(
        "/usr/bin/open",
        &[
            "-n",
            "-a",
            helper().to_str().ok_or_else(Error::internal)?,
            "--args",
            "--authorize",
        ],
        10,
    )
    .await?;
    Ok(())
}
// LaunchServices initializes CoreLocation. Only --authorize can present a window.
// Refuse a legacy foreground bundle here so even an interrupted upgrade cannot flash.
async fn status() -> Option<String> {
    let app = helper();
    let plist = std::fs::read_to_string(app.join("Contents/Info.plist")).ok()?;
    if !re!(r"<key>LSUIElement</key>\s*<true\s*/>").is_match(&plist) {
        return None;
    }
    let dir = tempfile::Builder::new()
        .prefix("bjut-wifi-")
        .tempdir()
        .ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).ok()?;
    }
    let file = tempfile::NamedTempFile::new_in(dir.path()).ok()?;
    let mut launcher = command("/usr/bin/open")
        .args(["-n", "-g", "-W", "-a"])
        .arg(&app)
        .arg("--stdout")
        .arg(file.path())
        .args(["--stderr", "/dev/null", "--args", "--status"])
        .spawn()
        .ok()?;
    timeout(Duration::from_millis(4500), async {
        loop {
            let done = launcher.try_wait().ok()?.is_some();
            let data = tokio::fs::read(file.path()).await.ok()?;
            if data.len() > 16384 {
                return None;
            }
            if let Ok(v) = serde_json::from_slice::<Value>(&data) {
                if v["authorization"] == "authorized" && v["locationServicesEnabled"] == true {
                    return info(&string(&v["ssid"]), Some(true)).ssid;
                }
                return None;
            }
            if done {
                return None;
            }
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .ok()
    .flatten()
}
fn mac_summary(s: &str) -> Option<Wifi> {
    if !re!(r"(?m)^\s*InterfaceType\s*:\s*WiFi\s*$").is_match(s) {
        return None;
    }
    let active = re!(r"(?m)^\s*LinkStatusActive\s*:\s*(TRUE|FALSE)\s*$")
        .captures(s)
        .map(|m| &m[1] == "TRUE");
    let name = re!(r"(?m)^[ \t]*SSID[ \t]*:[ \t]*(.*?)[ \t]*$")
        .captures(s)
        .map(|m| m[1].to_owned())
        .unwrap_or_default();
    let wifi = info(&name, active);
    (wifi.ssid_status != "unavailable" || active.is_some()).then_some(wifi)
}
async fn airport_report(level: &str) -> Result<Vec<Value>> {
    let report = run(
        "/usr/sbin/system_profiler",
        &["-detailLevel", level, "-json", "SPAirPortDataType"],
        15,
    )
    .await?;
    let v: Value = serde_json::from_str(&report)?;
    Ok(v["SPAirPortDataType"]
        .as_array()
        .ok_or_else(Error::parse)?
        .iter()
        .flat_map(|section| {
            section["spairport_airport_interfaces"]
                .as_array()
                .into_iter()
                .flatten()
                .cloned()
        })
        .collect())
}
pub async fn current() -> Result<Wifi> {
    if let Some(name) = status().await {
        return Ok(info(&name, Some(true)));
    }
    if let Ok(device) = mac_wifi().await {
        let result = run(
            "/usr/sbin/networksetup",
            &["-getairportnetwork", &device],
            5,
        )
        .await
        .unwrap_or_default();
        if let Some(n) = result.strip_prefix("Current Wi-Fi Network: ")
            && info(n, None).ssid.is_some()
        {
            return Ok(info(n, Some(true)));
        }
        if let Ok(report) = run("/usr/sbin/ipconfig", &["getsummary", &device], 5).await
            && let Some(v) = mac_summary(&report)
        {
            return Ok(v);
        }
    }
    let items = airport_report("basic").await?;
    let mut state = None;
    for item in items {
        match item["spairport_status_information"].as_str() {
            Some("spairport_status_connected") => {
                return Ok(info(
                    &string(&item["spairport_current_network_information"]["_name"]),
                    Some(true),
                ));
            }
            Some("spairport_status_not_connected" | "spairport_status_off") => state = Some(false),
            _ => (),
        }
    }
    Ok(info("", state))
}
pub async fn connect_preferred() -> Result<bool> {
    let mut candidates = Vec::new();
    for item in airport_report("full").await? {
        let device = string(&item["_name"]);
        for entry in std::iter::once(&item["spairport_current_network_information"]).chain(
            item["spairport_airport_other_local_wireless_networks"]
                .as_array()
                .into_iter()
                .flatten(),
        ) {
            let name = string(&entry["_name"]);
            if device.is_empty() || environment(Some(&name)) == "unknown" {
                continue;
            }
            let level = re!(r"(?i)(-?\d+(?:\.\d+)?)\s*dBm")
                .captures(&string(&entry["spairport_signal_noise"]))
                .and_then(|c| c[1].parse::<f64>().ok())
                .map(|v| (v * 10.) as i32)
                .unwrap_or(i32::MIN);
            candidates.push((level, device.clone(), name));
        }
    }
    let Some((_, device, ssid)) = candidates.into_iter().max_by_key(|v| v.0) else {
        return Ok(false);
    };
    run(
        "/usr/sbin/networksetup",
        &["-setairportnetwork", &device, &ssid],
        15,
    )
    .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricted_names_never_become_a_network_identity() {
        let w = mac_summary("InterfaceType : WiFi\nLinkStatusActive : TRUE\nSSID : <redacted>\n")
            .unwrap();
        assert_eq!(w.ssid_status, "restricted");
        assert!(w.ssid.is_none());
        assert_eq!(w.wifi_connected, Some(true));
        assert!(mac_summary("InterfaceType : Ethernet\nLinkStatusActive : TRUE").is_none());
        assert_eq!(environment(Some("bjut_wifi")), "campus");
        assert_eq!(environment(Some("BJUT-SUSHE-TEST")), "dorm");
        assert_eq!(environment(Some("not_bjut_wifi")), "unknown");
    }
}

// -b reports byte counters. Use the link row once, not one row per IP address.
fn link_bytes(output: &str, device: &str) -> Option<(u64, u64)> {
    let mut lines = output.lines();
    let labels = lines.next()?.split_whitespace().collect::<Vec<_>>();
    let rx = labels.iter().position(|s| *s == "Ibytes")?;
    let tx = labels.iter().position(|s| *s == "Obytes")?;
    let values = lines
        .map(|row| row.split_whitespace().collect::<Vec<_>>())
        .find(|row| {
            row.first() == Some(&device) && row.get(2).is_some_and(|v| v.starts_with("<Link#"))
        })?;
    Some((values.get(rx)?.parse().ok()?, values.get(tx)?.parse().ok()?))
}
pub async fn traffic() -> Result<(String, u64, u64)> {
    let device = mac_wifi().await?;
    let raw = run("/usr/sbin/netstat", &["-ibn", "-I", &device], 4).await?;
    let (rx, tx) = link_bytes(&raw, &device).ok_or_else(Error::remote)?;
    Ok((device, rx, tx))
}

#[cfg(test)]
mod traffic_tests {
    use super::*;
    #[test]
    fn link_row_only() {
        let text = "Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
en0 1500 <Link#1> masked 1 2 1024 3 4 2048 1
en0 1500 10.0 masked 9 9 9 9 9 9 9";
        assert_eq!(link_bytes(text, "en0"), Some((1024, 2048)));
    }
    #[tokio::test]
    #[ignore = "read this Mac's Wi-Fi counters"]
    async fn read_counters() {
        let (device, _, _) = traffic().await.unwrap();
        assert!(!device.is_empty());
    }
}
