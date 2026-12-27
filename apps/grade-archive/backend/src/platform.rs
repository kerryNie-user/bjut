use crate::{Error, Result};
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};
use zeroize::Zeroizing;

#[cfg(target_os = "macos")]
pub use crate::installer::install_update;
pub fn home() -> PathBuf {
    env::home_dir().expect("home directory")
}
pub fn data_dir(name: &str) -> PathBuf {
    #[cfg(target_os = "macos")]
    let base = home().join("Library/Application Support");
    #[cfg(windows)]
    let base = env::var_os("LOCALAPPDATA")
        .or_else(|| env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("AppData/Local"));
    #[cfg(not(any(target_os = "macos", windows)))]
    let base = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".local/share"));
    base.join(name)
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
#[cfg(target_os = "macos")]
mod vault {
    use super::*;
    const SERVICE: &str = "cn.local.grade-archive";
    pub async fn has(name: &str) -> Result<bool> {
        match output(
            command("/usr/bin/security").args(["find-generic-password", "-s", SERVICE, "-a", name]),
            30,
        )
        .await?
        .status
        .code()
        {
            Some(0) => Ok(true),
            Some(44) => Ok(false),
            _ => Err(credential_err()),
        }
    }
    pub async fn read(name: &str) -> Result<Zeroizing<String>> {
        // -w presents non-ASCII data as unlabelled hex. -g distinguishes
        // encoded bytes from an ASCII password that happens to look like hex.
        let output = output(
            command("/usr/bin/security")
                .args(["find-generic-password", "-s", SERVICE, "-a", name, "-g"])
                .stdout(Stdio::null())
                .stderr(Stdio::piped()),
            90,
        )
        .await
        .map_err(|_| credential_err())?;
        let ok = output.status.success();
        let secret = Zeroizing::new(output.stderr);
        if !ok {
            return Err(credential_err());
        }
        let raw = std::str::from_utf8(&secret)
            .map_err(|_| credential_err())?
            .trim_end_matches(['\r', '\n'])
            .strip_prefix("password: ")
            .ok_or_else(credential_err)?;
        let data = if let Some(text) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
            text.to_string()
        } else if let Some(encoded) = raw
            .strip_prefix("0x")
            .and_then(|s| s.split_whitespace().next())
        {
            String::from_utf8(hex::decode(encoded).map_err(|_| credential_err())?)
                .map_err(|_| credential_err())?
        } else {
            return Err(credential_err());
        };
        if data.is_empty() {
            return Err(credential_err());
        }
        Ok(Zeroizing::new(data))
    }
    pub async fn save(name: &str, password: &str) -> Result<()> {
        // Keep the password off the command line and out of diagnostics.
        if name.contains(['\n', '\r', '\0', '"', '\\']) {
            return Err(Error::invalid("请输入有效的教务账号"));
        }
        let mut p = command("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = Zeroizing::new(format!(
            "add-generic-password -U -s {SERVICE} -a \"{name}\" -X {}\n",
            hex::encode(password)
        ));
        let mut pipe = p.stdin.take().ok_or_else(credential_err)?;
        pipe.write_all(input.as_bytes()).await?;
        drop(pipe);
        let result = tokio::time::timeout(Duration::from_secs(90), p.wait_with_output())
            .await
            .map_err(|_| credential_err())??;
        if !result.status.success() || !result.stderr.is_empty() || !has(name).await? {
            return Err(credential_err());
        }
        Ok(())
    }
    pub async fn delete(name: &str) -> Result<()> {
        if matches!(
            output(
                command("/usr/bin/security").args([
                    "delete-generic-password",
                    "-s",
                    SERVICE,
                    "-a",
                    name
                ]),
                60
            )
            .await?
            .status
            .code(),
            Some(0 | 44)
        ) {
            Ok(())
        } else {
            Err(credential_err())
        }
    }
}
#[cfg(windows)]
mod vault {
    use super::*;
    use std::collections::BTreeMap;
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
}
#[cfg(not(any(windows, target_os = "macos")))]
mod vault {
    use super::*;
    pub async fn has(_: &str) -> Result<bool> {
        Ok(false)
    }
    pub async fn read(_: &str) -> Result<Zeroizing<String>> {
        Err(Error::unsupported())
    }
    pub async fn save(_: &str, _: &str) -> Result<()> {
        Err(Error::unsupported())
    }
    pub async fn delete(_: &str) -> Result<()> {
        Err(Error::unsupported())
    }
}
pub use vault::{delete, has, read, save};

pub async fn restart(domain: &str) -> Result<()> {
    let privilege = || {
        Error::new(
            503,
            "PRIVILEGE_HELPER_UNAVAILABLE",
            "无法应用本地域名，请检查系统授权",
        )
    };
    if cfg!(target_os = "macos") {
        let uid = run("/usr/bin/id", &["-u"], 5)
            .await?
            .parse::<u32>()
            .map_err(|_| Error::internal())?;
        let target = format!("gui/{uid}/cn.local.grade-archive");
        run("/bin/launchctl", &["print", &target], 8)
            .await
            .map_err(|_| {
                Error::new(
                    503,
                    "SERVICE_RESTART_UNAVAILABLE",
                    "成绩后台服务未安装或未运行",
                )
            })?;
        let helper = "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain";
        if run("/usr/bin/sudo", &["-n", helper, "apply", domain], 30)
            .await
            .is_err()
        {
            run(
                "/usr/bin/osascript",
                &[
                    "-e",
                    &format!(
                        "do shell script \"{helper} apply {domain}\" with administrator privileges"
                    ),
                ],
                120,
            )
            .await
            .map_err(|_| privilege())?;
        }
        command("/bin/sh")
            .args([
                "-c",
                "/bin/sleep 5; exec /bin/launchctl kickstart -k \"$1\"",
                "restart",
                &target,
            ])
            .kill_on_drop(false)
            .stdout(Stdio::null())
            .spawn()?;
    } else if cfg!(windows) {
        let hosts =
            PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
                .join("System32/drivers/etc/hosts");
        if !std::fs::read_to_string(hosts)?.lines().any(|line| {
            let mut labels = line
                .split('#')
                .next()
                .unwrap_or_default()
                .split_whitespace();
            labels.next() == Some("127.0.0.1") && labels.any(|l| l == domain)
        }) {
            return Err(privilege());
        }
        atomic_write(&data_dir("GradeArchive").join("domain"), domain.as_bytes())?;
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            std::process::exit(0)
        });
    } else {
        return Err(Error::unsupported());
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
#[tokio::test]
#[ignore = "uses and deletes a unique synthetic password in the local keychain"]
async fn disposable_keychain_roundtrip() {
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
