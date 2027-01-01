use super::*;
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
