pub mod wifi;
pub use wifi::interface;
mod vault;
use crate::{Error, Result, platform};
use std::path::{Path, PathBuf};
pub use vault::{delete, has, read, save};
pub fn file_dialog() -> tokio::process::Command {
    let mut c = platform::command("zenity");
    c.args(["--file-selection", "--title=选择已下载的学习通资料"]);
    c
}
pub fn dialog_cancelled(status: std::process::ExitStatus) -> bool {
    status.code() == Some(1)
}
pub async fn reveal(path: &Path) -> Result<String> {
    platform::run(
        "xdg-open",
        &[&path.parent().unwrap_or(path).to_string_lossy()],
        10,
    )
    .await
}
use super::{command, home, run};
use std::{env, os::unix::fs::PermissionsExt, process::Stdio};
pub fn data_dir(name: &str) -> PathBuf {
    env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home().join(".local/share"))
        .join(name)
}
pub fn desktop_path() -> Option<PathBuf> {
    let path = std::process::Command::new("/usr/bin/xdg-user-dir")
        .arg("DESKTOP")
        .output()
        .ok()?;
    if !path.status.success() {
        return None;
    }
    let p = PathBuf::from(String::from_utf8(path.stdout).ok()?.trim());
    p.is_absolute().then_some(p)
}
pub fn domain_file(_: &Path) -> PathBuf {
    "/etc/bjut/domain".into()
}
pub fn hosts_file() -> PathBuf {
    "/etc/hosts".into()
}
pub fn share_domain_file(path: &Path) -> Result<()> {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644))?;
    Ok(())
}
pub async fn ensure_running() -> Result<()> {
    run(
        "/usr/bin/systemctl",
        &["--user", "start", "bjut.service"],
        20,
    )
    .await
    .map(|_| ())
}
pub async fn open_url(url: &str) -> Result<()> {
    command("/usr/bin/xdg-open")
        .arg(url)
        .kill_on_drop(false)
        .stdout(Stdio::null())
        .spawn()?;
    Ok(())
}
pub async fn restart(domain: &str) -> Result<()> {
    if std::fs::read_to_string(domain_file(Path::new("")))
        .unwrap_or_default()
        .trim()
        != domain
    {
        run(
            "/usr/bin/pkexec",
            &["/usr/lib/bjut/bjut-server", "--apply-domain", domain],
            120,
        )
        .await
        .map_err(|_| {
            Error::new(
                503,
                "PRIVILEGE_HELPER_UNAVAILABLE",
                "请授权修改本机域名，并检查 hosts 文件",
            )
        })?;
    }
    run(
        "/usr/bin/systemctl",
        &["--user", "is-active", "bjut.service"],
        6,
    )
    .await
    .map_err(|_| Error::conflict("请先安装并启动 BJUT 用户服务"))?;
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let _ = command("/usr/bin/systemctl")
            .args(["--user", "restart", "--no-block", "bjut.service"])
            .kill_on_drop(false)
            .status()
            .await;
    });
    Ok(())
}

pub async fn install_update(path: &Path) -> Result<()> {
    // Use a separate user scope so restarting bjut.service cannot terminate dpkg.
    let result = platform::output(
        command("/usr/bin/systemd-run")
            .args([
                "--user",
                "--collect",
                "--quiet",
                "--wait",
                "/usr/bin/pkexec",
                "/usr/bin/dpkg",
                "--install",
            ])
            .arg(path),
        300,
    )
    .await?;
    if !result.status.success() {
        return Err(Error::conflict("未完成安装，请确认系统授权后重试"));
    }
    Ok(())
}
