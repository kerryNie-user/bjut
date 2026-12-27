pub mod wifi;
pub use wifi::interface;
mod vault;
use crate::{Error, Result, platform};
use std::path::{Path, PathBuf};
pub use vault::{delete, has, read, save};
pub fn file_dialog() -> tokio::process::Command {
    let mut c = platform::command("powershell.exe");
    c.args([
        "-STA",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = '选择已下载的学习通资料'
if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }"#,
    ]);
    c
}
pub fn dialog_cancelled(_: std::process::ExitStatus) -> bool {
    false
}
pub async fn reveal(path: &Path) -> Result<String> {
    let name = path.to_string_lossy();
    platform::run("explorer.exe", &["/select,", &name], 10).await
}
use super::{command, home, output};
use std::{env, process::Stdio};
pub fn data_dir(name: &str) -> PathBuf {
    env::var_os("LOCALAPPDATA")
        .or_else(|| env::var_os("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("AppData/Local"))
        .join(name)
}
pub fn desktop_path() -> Option<PathBuf> {
    env::var_os("OneDrive")
        .map(|p| PathBuf::from(p).join("Desktop"))
        .filter(|p| p.is_dir())
}
pub fn domain_file(data: &Path) -> PathBuf {
    env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .filter(|dir| dir.join("dist/index.html").is_file())
        .unwrap_or_else(|| data.to_path_buf())
        .join("domain")
}
pub fn hosts_file() -> PathBuf {
    PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()))
        .join("System32/drivers/etc/hosts")
}
pub fn flush_dns_cache() {
    use std::os::windows::process::CommandExt;
    if let Some(root) = env::var_os("SystemRoot") {
        let _ = std::process::Command::new(PathBuf::from(root).join("System32/ipconfig.exe"))
            .creation_flags(0x08000000)
            .arg("/flushdns")
            .output();
    }
}
pub fn share_domain_file(_: &Path) -> Result<()> {
    Ok(())
}

fn spawn_service(mode: &str) -> Result<()> {
    let mut child = tokio::process::Command::new(env::current_exe()?);
    child
        .arg(mode)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .spawn()?;
    Ok(())
}
pub async fn ensure_running() -> Result<()> {
    if tokio::net::TcpStream::connect("127.0.0.1:4319")
        .await
        .is_err()
    {
        spawn_service("--serve")?;
    }
    Ok(())
}
pub async fn open_url(url: &str) -> Result<()> {
    command("explorer.exe")
        .arg(url)
        .kill_on_drop(false)
        .stdout(Stdio::null())
        .spawn()?;
    Ok(())
}
pub async fn restart(domain: &str) -> Result<()> {
    let current = domain_file(&data_dir("GradeArchive"));
    if std::fs::read_to_string(current).unwrap_or_default().trim() != domain {
        let script = r#"$ErrorActionPreference='Stop'
$p=Start-Process -FilePath $env:BJUT_SERVICE -ArgumentList @('--apply-domain',$env:BJUT_DOMAIN) -Verb RunAs -Wait -PassThru
exit $p.ExitCode"#;
        let result = output(
            command("powershell.exe")
                .env("BJUT_SERVICE", env::current_exe()?)
                .env("BJUT_DOMAIN", domain)
                .args(["-NoProfile", "-NonInteractive", "-Command", script]),
            150,
        )
        .await?;
        if !result.status.success() {
            return Err(Error::conflict("请授权修改本机域名，并检查 hosts 文件"));
        }
    }
    spawn_service("--restart")?;
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        std::process::exit(0)
    });
    Ok(())
}

pub async fn serve_domain(router: axum::Router, stop: tokio_util::sync::CancellationToken) {
    let Ok(listener) = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 80)).await
    else {
        return;
    };
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(stop.cancelled_owned())
            .await;
    });
}

pub async fn install_update(path: &Path) -> Result<()> {
    let script = r#"$ErrorActionPreference='Stop'
Start-Process -FilePath $env:BJUT_INSTALLER -ArgumentList @('/UPDATE','/NORESTART','/SILENT')"#;
    let result = output(
        command("powershell.exe").env("BJUT_INSTALLER", path).args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ]),
        180,
    )
    .await?;
    if !result.status.success() {
        return Err(Error::conflict("未启动安装器，请确认系统授权后重试"));
    }
    Ok(())
}
