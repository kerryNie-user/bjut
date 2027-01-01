use super::*;
use crate::{Value, transport::string};
pub async fn interfaces(wifi: bool) -> Result<Vec<Interface>> {
    let raw = output(
        command("powershell.exe")
            .env("BJUT_TRAFFIC", "0")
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
pub async fn traffic() -> Result<(String, u64, u64)> {
    let out = output(
        command("powershell.exe")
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
