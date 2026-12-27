use crate::{
    Error, Result, Value,
    platform::{command, data_dir, run},
    transport::{mac_wifi, string},
};
use serde::Serialize;
use std::{path::PathBuf, time::Duration};
use tokio::time::{sleep, timeout};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wifi {
    pub ssid: Option<String>,
    ssid_status: &'static str,
    pub wifi_connected: Option<bool>,
}
pub fn environment(ssid: Option<&str>) -> &'static str {
    let s = ssid.unwrap_or_default().trim().to_ascii_lowercase();
    if s == "bjut_wifi" {
        "campus"
    } else if s.starts_with("bjut-sushe-") {
        "dorm"
    } else {
        "unknown"
    }
}
fn info(name: &str, active: Option<bool>) -> Wifi {
    let name = name.trim();
    let status = if active == Some(false) {
        "disconnected"
    } else if name.eq_ignore_ascii_case("<redacted>") {
        "restricted"
    } else if name.is_empty() {
        "unavailable"
    } else {
        "available"
    };
    let ssid = (status == "available").then(|| name.to_owned());
    Wifi {
        wifi_connected: if ssid.is_some() { Some(true) } else { active },
        ssid,
        ssid_status: status,
    }
}
fn helper() -> PathBuf {
    data_dir("BJUT Network").join("BJUT Wi-Fi.app")
}
pub async fn authorize() -> Result<()> {
    if !cfg!(target_os = "macos") {
        return Err(Error::unsupported());
    }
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
async fn interfaces(level: &str) -> Result<Vec<Value>> {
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
    if cfg!(windows) {
        let s = run("netsh.exe", &["wlan", "show", "interfaces"], 10).await?;
        let name = re!(r"(?im)^\s*SSID\s*:\s*(.+?)\s*$")
            .captures(&s)
            .map(|m| m[1].to_string())
            .unwrap_or_default();
        let off = re!(r"(?im)^\s*(State|状态)\s*:\s*(disconnected|已断开连接|已断开|未连接)\s*$")
            .is_match(&s);
        return Ok(info(&name, off.then_some(false)));
    }
    if !cfg!(target_os = "macos") {
        return Ok(info("", None));
    }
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
    let items = interfaces("basic").await?;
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
    if cfg!(windows) {
        let report = run("netsh.exe", &["wlan", "show", "networks", "mode=bssid"], 10).await?;
        let mut current = None;
        for line in report.lines() {
            if let Some(m) = re!(r"(?i)^\s*SSID\s+\d+\s*:\s*(.+?)\s*$").captures(line) {
                current = None;
                if environment(Some(&m[1])) != "unknown" {
                    candidates.push((i32::MIN, String::new(), m[1].to_owned()));
                    current = Some(candidates.len() - 1)
                }
            } else if let Some(index) = current
                && let Some(m) = re!(r"(?i)^\s*(?:Signal|信号)\s*:\s*(\d+)%").captures(line)
            {
                candidates[index].0 = m[1].parse().unwrap_or_default()
            }
        }
    } else if cfg!(target_os = "macos") {
        for item in interfaces("full").await? {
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
    }
    let Some((_, device, ssid)) = candidates.into_iter().max_by_key(|v| v.0) else {
        return Ok(false);
    };
    if cfg!(windows) {
        run(
            "netsh.exe",
            &[
                "wlan",
                "connect",
                &format!("name={ssid}"),
                &format!("ssid={ssid}"),
            ],
            15,
        )
        .await?;
    } else {
        run(
            "/usr/sbin/networksetup",
            &["-setairportnetwork", &device, &ssid],
            15,
        )
        .await?;
    }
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
