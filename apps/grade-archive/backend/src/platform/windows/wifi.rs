use crate::transport::Interface;
use crate::{
    Error, Result, Value,
    network::wifi::{Wifi, environment, info},
    platform::run,
    transport::string,
};
pub async fn authorize() -> Result<()> {
    run(
        "powershell.exe",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Process 'ms-settings:privacy-location'",
        ],
        15,
    )
    .await
    .map(|_| ())
}
pub async fn interfaces(wifi: bool) -> Result<Vec<Interface>> {
    let raw = crate::platform::output(
        crate::platform::command("powershell.exe")
            .env("BJUT_WIFI_ONLY", if wifi { "1" } else { "0" })
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("network.ps1"),
            ]),
        8,
    )
    .await?;
    if !raw.status.success() {
        return Err(Error::remote());
    }
    let raw = String::from_utf8_lossy(&raw.stdout);
    let ip: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))?;
    Ok(ip
        .as_array()
        .ok_or_else(Error::remote)?
        .iter()
        .filter_map(|item| {
            let local = string(&item["localAddress"]).parse().ok()?;
            let index = item["interfaceIndex"].as_u64()?.try_into().ok()?;
            let dns = item["dnsServers"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| string(v).parse().ok())
                .collect();
            Interface::new(index, local, dns).ok()
        })
        .collect())
}
fn wlan_text(bytes: &[u8]) -> std::borrow::Cow<'_, str> {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.into(),
        Err(_) => encoding_rs::GBK.decode(bytes).0,
    }
}

fn current_wifi(s: &str) -> Wifi {
    if s.contains("ms-settings:privacy-location")
        || s.contains("位置权限")
        || s.contains("location permission")
    {
        return info("<redacted>", None);
    }
    let name = re!(r"(?im)^\s*SSID\s*:\s*(.+?)\s*$")
        .captures(s)
        .map(|m| m[1].to_string())
        .unwrap_or_default();
    let off =
        re!(r"(?im)^\s*(State|状态)\s*:\s*(disconnected|已断开连接|已断开|未连接)\s*$").is_match(s);
    info(&name, off.then_some(false))
}
pub async fn current() -> Result<Wifi> {
    let o = crate::platform::output(
        crate::platform::command("netsh.exe").args(["wlan", "show", "interfaces"]),
        10,
    )
    .await?;
    let wifi = current_wifi(&wlan_text(&o.stdout));
    if o.status.success() || wifi.ssid_status == "restricted" {
        Ok(wifi)
    } else {
        Err(Error::remote())
    }
}
pub async fn connect_preferred() -> Result<bool> {
    let mut candidates = Vec::new();
    let output = crate::platform::output(
        crate::platform::command("netsh.exe").args(["wlan", "show", "networks", "mode=bssid"]),
        10,
    )
    .await?;
    if !output.status.success() {
        return Err(Error::remote());
    }
    let report = wlan_text(&output.stdout);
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
    let Some((_, _, ssid)) = candidates.into_iter().max_by_key(|v| v.0) else {
        return Ok(false);
    };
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
    Ok(true)
}

#[test]
fn windows_wlan_reports_localized_state_and_privacy() {
    let (gbk, _, _) = encoding_rs::GBK.encode("状态 : 已断开连接\r\n");
    assert_eq!(current_wifi(&wlan_text(&gbk)).ssid_status, "disconnected");
    assert_eq!(
        current_wifi("SSID : BJUT_wifi\r\nBSSID : ignored")
            .ssid
            .as_deref(),
        Some("BJUT_wifi")
    );
    assert_eq!(
        current_wifi("ms-settings:privacy-location").ssid_status,
        "restricted"
    );
}

pub async fn traffic() -> Result<(String, u64, u64)> {
    let out = crate::platform::output(
        crate::platform::command("powershell.exe")
            .env("BJUT_WIFI_ONLY", "1")
            .env("BJUT_TRAFFIC", "1")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("network.ps1"),
            ]),
        8,
    )
    .await?;
    if !out.status.success() {
        return Err(Error::remote());
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let counters: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))?;
    Ok((
        string(&counters["id"]),
        counters["rx"].as_u64().ok_or_else(Error::remote)?,
        counters["tx"].as_u64().ok_or_else(Error::remote)?,
    ))
}
