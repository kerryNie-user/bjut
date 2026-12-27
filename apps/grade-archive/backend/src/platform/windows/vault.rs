use crate::{Result, platform::*};
use std::collections::BTreeMap;
use zeroize::Zeroizing;
fn file() -> PathBuf {
    data_dir("GradeArchive").join("credentials.json")
}
fn entries() -> Result<BTreeMap<String, String>> {
    if !file().try_exists()? {
        return Ok(BTreeMap::new());
    }
    serde_json::from_slice(&std::fs::read(file())?).map_err(|_| credential_err())
}
async fn dpapi(secret: &str, encrypt: bool) -> Result<String> {
    let code = if encrypt {
        include_str!("protect.ps1")
    } else {
        include_str!("unprotect.ps1")
    };
    let o = output(
        command("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code])
            .env("GRADE_ARCHIVE_CREDENTIAL", secret),
        30,
    )
    .await?;
    let value = String::from_utf8_lossy(&o.stdout)
        .trim_end_matches(['\r', '\n'])
        .to_string();
    if !o.status.success() || value.is_empty() {
        return Err(credential_err());
    }
    Ok(value)
}
pub async fn has(name: &str) -> Result<bool> {
    Ok(entries()?.contains_key(name))
}
pub async fn read(name: &str) -> Result<Zeroizing<String>> {
    Ok(Zeroizing::new(
        dpapi(entries()?.get(name).ok_or_else(credential_err)?, false).await?,
    ))
}
pub async fn save(name: &str, password: &str) -> Result<()> {
    let mut values = entries()?;
    values.insert(name.into(), dpapi(password, true).await?);
    atomic_write(&file(), &serde_json::to_vec(&values)?)
}
pub async fn delete(name: &str) -> Result<()> {
    let mut values = entries()?;
    if values.remove(name).is_some() {
        atomic_write(&file(), &serde_json::to_vec(&values)?)?
    }
    Ok(())
}
