use crate::{
    Error, Result,
    network::wifi::{Wifi, environment, info},
    platform::{command, output},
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
#[test]
fn campus_candidates_only() {
    assert_eq!(
        best("99:other\n50:bjut_wifi\n62:bjut-sushe-test"),
        Some("bjut-sushe-test")
    );
}

pub async fn traffic() -> Result<(String, u64, u64)> {
    let dev = crate::transport::system::devices(true)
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
