use super::{atomic_write, data_dir, domain_file, hosts_file};
use crate::{App, Error, Result, Value, settings};
use std::{fs, path::Path, time::Duration};
use tokio::time::sleep;

pub async fn watch(app: App) {
    // A periodic check is not a network change. Keep active school sessions
    // until the adapter, source address or its DNS list actually changes.
    let mut previous = tokio::select! {
        _ = app.shutdown.cancelled() => return,
        value = crate::transport::system::interfaces(false) => value.ok(),
    };
    loop {
        tokio::select! {
            _ = app.shutdown.cancelled() => return,
            _ = sleep(Duration::from_secs(30)) => {}
        }
        let current = tokio::select! {
            _ = app.shutdown.cancelled() => return,
            value = crate::transport::system::interfaces(false) => value,
        };
        let changed = if let Ok(current) = current {
            let changed = previous.as_ref().is_some_and(|old| old != &current);
            previous = Some(current);
            changed
        } else {
            false
        };
        if changed {
            app.network.change();
        } else {
            app.network.mark_check();
        }
    }
}

const START: &str = "# BEGIN BJUT APP";
const END: &str = "# END BJUT APP";

// Preserve hosts entries byte for byte, including legacy Windows encodings. Only replace our marked block.
fn mapped_hosts(raw: &[u8], domain: Option<&str>) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut managed = false;
    let mut existing = false;
    let invalid = || Error::conflict("本机已有冲突的域名记录，原有配置未更改");
    for line in raw.split_inclusive(|&ch| ch == b'\n') {
        let text = String::from_utf8_lossy(line);
        match text.trim() {
            START if !managed => {
                managed = true;
                continue;
            }
            END if managed => {
                managed = false;
                continue;
            }
            START | END => return Err(invalid()),
            _ => {}
        }
        if managed {
            continue;
        }
        if let Some(domain) = domain {
            let mut words = text
                .split('#')
                .next()
                .unwrap_or_default()
                .split_whitespace();
            let address = words.next();
            if words.any(|name| name.eq_ignore_ascii_case(domain)) {
                if address != Some("127.0.0.1") {
                    return Err(invalid());
                }
                existing = true;
            }
        }
        output.extend_from_slice(line);
    }
    if managed {
        return Err(invalid());
    }
    if let Some(domain) = domain.filter(|_| !existing) {
        let eol = if cfg!(windows) { "\r\n" } else { "\n" };
        if !output.is_empty() && !output.ends_with(b"\n") {
            output.extend_from_slice(eol.as_bytes())
        }
        output
            .extend_from_slice(format!("{START}{eol}127.0.0.1 {domain}{eol}{END}{eol}").as_bytes());
    }
    Ok(output)
}

fn save_domain(hosts: &Path, record: &Path, domain: Option<&str>) -> Result<()> {
    let original = fs::read(hosts)?;
    let next = mapped_hosts(&original, domain)?;
    if next != original {
        if !fs::symlink_metadata(hosts)?.is_file() {
            return Err(Error::invalid("hosts 文件无效"));
        }
        // Retain system-owned ACLs and file metadata.
        if let Err(err) = fs::write(hosts, &next) {
            let _ = fs::write(hosts, &original);
            return Err(err.into());
        }
    }
    let result = if let Some(domain) = domain {
        atomic_write(record, domain.as_bytes()).and_then(|_| super::share_domain_file(record))
    } else if record.exists() {
        fs::remove_file(record).map_err(Into::into)
    } else {
        Ok(())
    };
    if result.is_err() && next != original {
        let _ = fs::write(hosts, original);
    }
    result
}

pub fn configure_domain(arg: Option<&str>, remove: bool) -> Result<()> {
    let record = domain_file(&data_dir("GradeArchive"));
    let stored = fs::read_to_string(&record).ok();
    let domain = if remove {
        None
    } else {
        Some(settings::domain(
            arg.or(stored.as_deref()).unwrap_or("bjut.com"),
        )?)
    };
    save_domain(&hosts_file(), &record, domain.as_deref())?;
    #[cfg(windows)]
    super::flush_dns_cache();
    Ok(())
}

pub async fn open_local() -> Result<()> {
    super::ensure_running().await?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(800))
        .build()?;
    let local = "http://127.0.0.1:4319";
    let domain = fs::read_to_string(domain_file(&data_dir("GradeArchive")))
        .ok()
        .and_then(|s| settings::domain(&s).ok())
        .unwrap_or_else(|| "bjut.com".into());
    for _ in 0..60 {
        if let Ok(response) = client.get(format!("{local}/api/session")).send().await
            && let Ok(session) = response.json::<Value>().await
            && session["csrfToken"].as_str().is_some_and(|s| s.len() == 64)
        {
            // A busy port 80 or an existing hosts override must never open a third-party page.
            let mut target = local.to_owned();
            let url = format!("http://{domain}");
            if tokio::net::lookup_host((domain.as_str(), 80))
                .await
                .is_ok_and(|mut it| it.all(|a| a.ip().is_loopback()))
                && let Ok(response) = client.get(format!("{url}/api/session")).send().await
                && let Ok(other) = response.json::<Value>().await
                && session["csrfToken"] == other["csrfToken"]
            {
                target = url;
            }
            return super::open_url(&target).await;
        }
        sleep(Duration::from_millis(200)).await;
    }
    Err(Error::conflict("本机服务未启动，请检查 4319 端口"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_unrelated_hosts_and_rejects_conflicts() {
        let original = b"# \x86 system\r\n127.0.0.1 localhost\r\n";
        let a = mapped_hosts(original, Some("bjut.com")).unwrap();
        assert_eq!(mapped_hosts(&a, Some("bjut.com")).unwrap(), a);
        let b = mapped_hosts(&a, Some("example.local")).unwrap();
        assert_eq!(mapped_hosts(&b, None).unwrap(), original);
        assert!(!String::from_utf8_lossy(&b).contains("bjut.com"));
        assert!(mapped_hosts(b"192.0.2.1 BJUT.COM\n", Some("bjut.com")).is_err());
        assert!(mapped_hosts(b"# BEGIN BJUT APP\nbroken\n", None).is_err());
    }
}
