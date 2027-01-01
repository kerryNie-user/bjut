//! Application-only storage shared by the desktop server and CLI.
//! Neither protocol SDK depends on this crate.
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::path::Path;
use std::{env, path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(feature = "selection")]
mod selection;
#[cfg(windows)]
mod windows;
#[cfg(feature = "selection")]
pub use selection::{Login, Profile, Selection};

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Invalid,
    Unavailable,
    Changed,
}
pub type Result<T> = std::result::Result<T, Error>;
fn credential_err() -> Error {
    Error::Unavailable
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Unavailable
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Unavailable
    }
}

// Keep legacy academic entries in place. Learning logins have their own
// service even when the user entered the same phone number for both.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Vault {
    Academic,
    My,
    Network,
    Learning,
    WebVpn,
    Github,
}
#[cfg(not(windows))]
impl Vault {
    fn service(self) -> &'static str {
        match self {
            Self::Academic => "cn.local.grade-archive",
            Self::My => "cn.local.grade-archive.my",
            Self::Network => "cn.local.grade-archive.network",
            Self::Learning => "cn.local.grade-archive.chaoxing",
            Self::WebVpn => "cn.local.grade-archive.webvpn",
            Self::Github => "cn.local.grade-archive.github",
        }
    }
}

pub fn gateway_preference(owner: &str) -> String {
    use sha2::Digest;
    format!("webvpn_direct:{}", hex::encode(sha2::Sha256::digest(owner)))
}

pub const ACADEMIC_USER: &str = "username";
pub const MY_USER: &str = "my_username";
pub const NETWORK_USER: &str = "network_username";
pub const LEARNING_POINTER: &str = "credentials.json";

#[cfg(target_os = "macos")]
pub fn data_dir(name: &str) -> PathBuf {
    env::home_dir()
        .expect("home directory")
        .join("Library/Application Support")
        .join(name)
}
#[cfg(target_os = "linux")]
pub fn data_dir(name: &str) -> PathBuf {
    env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| {
            env::home_dir()
                .expect("home directory")
                .join(".local/share")
        })
        .join(name)
}
#[cfg(windows)]
pub fn data_dir(name: &str) -> PathBuf {
    env::var_os("LOCALAPPDATA")
        .or_else(|| env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            env::home_dir()
                .expect("home directory")
                .join("AppData/Local")
        })
        .join(name)
}

fn command(path: &str) -> Command {
    let mut c = Command::new(path);
    #[cfg(windows)]
    c.creation_flags(0x08000000);
    c.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    c
}
async fn output(c: &mut Command, secs: u64) -> Result<std::process::Output> {
    tokio::time::timeout(Duration::from_secs(secs), c.output())
        .await
        .map_err(|_| Error::Unavailable)?
        .map_err(Into::into)
}

#[cfg(windows)]
fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let dir = path.parent().ok_or(Error::Unavailable)?;
    std::fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|_| Error::Unavailable)?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LearningPointer {
    pub slot: String,
}

impl LearningPointer {
    pub fn parse(raw: &[u8]) -> Option<Self> {
        let p: Self = serde_json::from_slice(raw).ok()?;
        let id = uuid::Uuid::parse_str(&p.slot).ok()?;
        (p.slot == id.to_string()).then_some(p)
    }
}

#[derive(Serialize, Deserialize)]
pub struct LearningCredentials {
    pub phone: String,
    pub password: String,
}
impl Drop for LearningCredentials {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.password.zeroize()
    }
}
impl LearningCredentials {
    pub fn valid(&self) -> bool {
        self.phone.len() == 11
            && self.phone.starts_with('1')
            && self.phone.bytes().all(|b| b.is_ascii_digit())
            && !self.password.is_empty()
            && self.password.encode_utf16().count() <= 256
    }
}
