use crate::{Error, Result, Value, json, platform};
use reqwest::{Client, Method};
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

fn failed() -> Error {
    Error::new(
        502,
        "clash_restore_failed",
        "Clash 原状态恢复失败，请检查 Clash 当前的模式和 TUN 状态。",
    )
}
fn unavailable() -> Error {
    Error::new(
        502,
        "clash_prepare_failed",
        "暂时无法通过 Clash 控制接口准备校园认证。",
    )
}
fn journal() -> PathBuf {
    platform::data_dir("BJUT Network").join("clash-recovery.json")
}
fn stamp() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn publish(path: &Path, record: &Value) -> Result<()> {
    let dir = path.parent().ok_or_else(unavailable)?;
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec(record)?)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path).map_err(|_| unavailable())?;
    Ok(())
}
fn read(path: &Path) -> Result<Option<Value>> {
    match std::fs::read(path) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| failed()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(failed()),
    }
}
async fn active(v: &Value) -> bool {
    let Some(pid) = v["ownerPid"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= i32::MAX as u64)
    else {
        return true;
    };
    platform::run("/bin/ps", &["-p", &pid.to_string(), "-o", "pid="], 3)
        .await
        .is_ok()
}
struct Lock {
    path: PathBuf,
    token: String,
}
impl Lock {
    async fn take() -> Result<Self> {
        let path = journal().with_extension("json.lock");
        let token = stamp();
        for _ in 0..3 {
            let record = json!({"token":token,"ownerPid":std::process::id()});
            if publish(&path, &record).is_ok() {
                return Ok(Self { path, token });
            }
            if let Some(prior) = read(&path)? {
                if active(&prior).await {
                    return Err(unavailable());
                }
                if read(&path)?.as_ref() == Some(&prior) {
                    std::fs::remove_file(&path)?
                }
            }
        }
        Err(unavailable())
    }
}
impl Drop for Lock {
    fn drop(&mut self) {
        if read(&self.path)
            .ok()
            .flatten()
            .is_some_and(|v| v["token"] == self.token)
        {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}
pub struct Recovery {
    client: Client,
    original: Value,
    token: String,
}
#[cfg(unix)]
async fn controller() -> Result<Client> {
    let uid = platform::run("/usr/bin/id", &["-u"], 5)
        .await?
        .parse::<u32>()
        .map_err(|_| unavailable())?;
    let socket = PathBuf::from(format!(
        "/var/run/clash-verge-service/users/{uid}/verge-mihomo.sock"
    ));
    Ok(Client::builder()
        .no_proxy()
        .unix_socket(socket)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()?)
}
#[cfg(not(unix))]
async fn controller() -> Result<Client> {
    Err(unavailable())
}
async fn call(c: &Client, method: Method, path: &str, patch: Option<&Value>) -> Result<Value> {
    let mut req = c.request(method, format!("http://localhost{path}"));
    if let Some(data) = patch {
        req = req.json(data)
    }
    let data = req
        .send()
        .await
        .map_err(|e| {
            let mut cause = std::error::Error::source(&e);
            while let Some(err) = cause {
                if err
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied)
                {
                    return Error::new(
                        502,
                        "clash_permission_denied",
                        "无法访问 Clash 控制接口，请检查本地服务权限。",
                    );
                }
                cause = err.source();
            }
            unavailable()
        })?
        .error_for_status()
        .map_err(|_| unavailable())?
        .bytes()
        .await?;
    if data.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&data).map_err(|_| unavailable())
}
fn config(v: &Value) -> Result<Value> {
    if !matches!(v["mode"].as_str(), Some("global" | "direct" | "rule"))
        || !v["tun"]["enable"].is_boolean()
    {
        return Err(unavailable());
    }
    Ok(json!({"mode":v["mode"],"tun":{"enable":v["tun"]["enable"]}}))
}
impl Recovery {
    async fn apply(c: &Client, settings: &Value, flush: bool) -> Result<()> {
        call(c, Method::PATCH, "/configs", Some(settings)).await?;
        if flush {
            for path in ["/cache/dns/flush", "/cache/fakeip/flush"] {
                call(c, Method::POST, path, None).await?;
            }
        }
        if config(&call(c, Method::GET, "/configs", None).await?)? != *settings {
            return Err(unavailable());
        }
        Ok(())
    }
    pub async fn recover() -> Result<()> {
        if !journal().try_exists()? {
            return Ok(());
        }
        let _lock = Lock::take().await?;
        let Some(saved) = read(&journal())? else {
            return Ok(());
        };
        if saved["version"] != 1 || !saved["token"].is_string() {
            return Err(failed());
        }
        if active(&saved).await {
            return Err(unavailable());
        }
        let original = config(&saved["original"]).map_err(|_| failed())?;
        Self::apply(&controller().await?, &original, false)
            .await
            .map_err(|_| failed())?;
        std::fs::remove_file(journal()).map_err(|_| failed())?;
        Ok(())
    }
    pub async fn prepare() -> Result<Self> {
        Self::recover().await?;
        let client = controller().await?;
        let original = config(&call(&client, Method::GET, "/configs", None).await?)?;
        let token = stamp();
        {
            let _lock = Lock::take().await?;
            publish(
                &journal(),
                &json!({"version":1,"token":token,"ownerPid":std::process::id(),"original":original}),
            )?;
        }
        let recovery = Self {
            client,
            original,
            token,
        };
        if let Err(e) = Self::apply(
            &recovery.client,
            &json!({"mode":"direct","tun":{"enable":false}}),
            true,
        )
        .await
        {
            recovery.restore().await?;
            return Err(e);
        }
        Ok(recovery)
    }
    pub async fn restore(&self) -> Result<()> {
        Self::apply(&self.client, &self.original, false)
            .await
            .map_err(|_| failed())?;
        let _lock = Lock::take().await.map_err(|_| failed())?;
        if read(&journal())?.is_some_and(|v| v["token"] == self.token) {
            std::fs::remove_file(journal()).map_err(|_| failed())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn journal_is_exclusive_and_refuses_corrupt_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recovery.json");
        assert_eq!(read(&path).unwrap(), None);
        publish(&path, &json!({"token":"original"})).unwrap();
        assert!(publish(&path, &json!({"token":"new"})).is_err());
        assert_eq!(read(&path).unwrap().unwrap()["token"], "original");
        std::fs::write(&path, "{").unwrap();
        assert!(read(&path).is_err());
    }
}
