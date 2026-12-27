use crate::{
    Error, Result, Value,
    network::wifi::{Wifi, environment, info},
    platform::run,
    transport::string,
};
use std::net::Ipv4Addr;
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
pub async fn interface(wifi: bool) -> Result<(Ipv4Addr, Vec<Ipv4Addr>)> {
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
    let local = string(&ip["localAddress"])
        .parse()
        .map_err(|_| Error::remote())?;
    let dns = ip["dnsServers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| string(v).parse().ok())
        .collect();
    Ok((local, dns))
}
pub async fn current() -> Result<Wifi> {
    let s = run("netsh.exe", &["wlan", "show", "interfaces"], 10).await?;
    let name = re!(r"(?im)^\s*SSID\s*:\s*(.+?)\s*$")
        .captures(&s)
        .map(|m| m[1].to_string())
        .unwrap_or_default();
    let off = re!(r"(?im)^\s*(State|状态)\s*:\s*(disconnected|已断开连接|已断开|未连接)\s*$")
        .is_match(&s);
    Ok(info(&name, off.then_some(false)))
}
pub async fn connect_preferred() -> Result<bool> {
    let mut candidates = Vec::new();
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
