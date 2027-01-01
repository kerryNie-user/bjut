use crate::{Result, Vault, atomic_write, command, credential_err, data_dir, output};
use std::collections::BTreeMap;
use std::path::PathBuf;
use zeroize::Zeroizing;
impl Vault {
    fn file(self) -> PathBuf {
        data_dir("GradeArchive").join(match self {
            Self::Academic => "credentials.json",
            Self::My => "my-protected.json",
            Self::Network => "network-protected.json",
            Self::Learning => "learning-protected.json",
            Self::WebVpn => "webvpn-protected.json",
            Self::Github => "github-protected.json",
        })
    }
    fn entries(self) -> Result<BTreeMap<String, String>> {
        if !self.file().try_exists()? {
            return Ok(BTreeMap::new());
        }
        serde_json::from_slice(&std::fs::read(self.file())?).map_err(|_| credential_err())
    }
}
async fn dpapi(secret: &str, encrypt: bool) -> Result<String> {
    let code = if encrypt {
        include_str!("windows/protect.ps1")
    } else {
        include_str!("windows/unprotect.ps1")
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
static WRITER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
impl Vault {
    pub async fn has(self, name: &str) -> Result<bool> {
        Ok(self.entries()?.contains_key(name))
    }
    pub async fn read(self, name: &str) -> Result<Zeroizing<String>> {
        Ok(Zeroizing::new(
            dpapi(self.entries()?.get(name).ok_or_else(credential_err)?, false).await?,
        ))
    }
    pub async fn save(self, name: &str, password: &str) -> Result<()> {
        let _write = WRITER.lock().await;
        let mut values = self.entries()?;
        values.insert(name.into(), dpapi(password, true).await?);
        atomic_write(&self.file(), &serde_json::to_vec(&values)?)
    }
    pub async fn delete(self, name: &str) -> Result<()> {
        let _write = WRITER.lock().await;
        let mut values = self.entries()?;
        if values.remove(name).is_some() {
            atomic_write(&self.file(), &serde_json::to_vec(&values)?)?
        }
        Ok(())
    }
}
