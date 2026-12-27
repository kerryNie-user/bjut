#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod os;
#[cfg(windows)]
#[path = "windows/mod.rs"]
mod os;
#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod os;
use crate::{Error, Result};
pub use os::*;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;
pub fn home() -> PathBuf {
    env::home_dir().expect("home directory")
}
pub fn command(path: &str) -> Command {
    let mut c = Command::new(path);
    #[cfg(windows)]
    c.creation_flags(0x08000000);
    c.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    c
}
pub async fn output(c: &mut Command, secs: u64) -> Result<std::process::Output> {
    tokio::time::timeout(Duration::from_secs(secs), c.output())
        .await
        .map_err(|_| Error::internal())?
        .map_err(Into::into)
}
pub async fn run(file: &str, args: &[&str], secs: u64) -> Result<String> {
    let o = output(command(file).args(args), secs).await?;
    if !o.status.success() {
        return Err(Error::internal());
    }
    Ok(String::from_utf8_lossy(&o.stdout)
        .trim_end_matches(['\r', '\n'])
        .to_string())
}
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let dir = path.parent().ok_or_else(Error::internal)?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}
fn credential_err() -> Error {
    Error::new(500, "CREDENTIAL_STORE_ERROR", "无法访问系统中保存的凭据")
}

pub fn desktop() -> PathBuf {
    desktop_path().unwrap_or_else(|| home().join("Desktop"))
}
#[cfg(not(target_os = "macos"))]
mod portable;
#[cfg(not(target_os = "macos"))]
pub use portable::*;
#[cfg(test)]
#[tokio::test]
#[ignore = "uses and deletes a unique synthetic password in the OS credential store"]
async fn disposable_vault_roundtrip() {
    let name = format!("bjut-test-{}", uuid::Uuid::new_v4());
    assert!(!has(&name).await.unwrap());
    let result = async {
        for secret in [
            "12345678",
            "deadbeef",
            "a\nb",
            "example '中文' \"quotes\" 试验",
            "another-$!\\ value",
        ] {
            save(&name, secret).await?;
            if read(&name).await?.as_str() != secret {
                return Err(Error::internal());
            }
        }
        Ok::<_, Error>(())
    }
    .await;
    delete(&name).await.unwrap();
    assert!(!has(&name).await.unwrap());
    result.unwrap();
}
