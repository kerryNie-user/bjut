pub mod wifi;
pub use wifi::interface;
mod vault;
use crate::{Error, Result, platform};
use std::path::{Path, PathBuf};
pub use vault::{delete, has, read, save};
pub fn file_dialog() -> tokio::process::Command {
    let mut c = platform::command("/usr/bin/osascript");
    c.args([
        "-e",
        r#"try
  activate
  return POSIX path of (choose file with prompt "选择已下载的学习通资料")
on error number -128
  return ""
end try"#,
    ]);
    c
}
pub fn dialog_cancelled(_: std::process::ExitStatus) -> bool {
    false
}
pub async fn reveal(path: &Path) -> Result<String> {
    let name = path.to_string_lossy();
    platform::run("/usr/bin/open", &["-R", &name], 10).await
}
mod installer;
mod monitor;
mod recovery;
use super::{command, home, run};
pub use installer::{install, install_update};
pub use monitor::{restore_network, retry_login, watch};
use std::process::Stdio;
pub fn data_dir(name: &str) -> PathBuf {
    home().join("Library/Application Support").join(name)
}
pub fn desktop_path() -> Option<PathBuf> {
    None
}
pub fn domain_file(_: &Path) -> PathBuf {
    "/Library/Application Support/BJUTApp/domain".into()
}
pub async fn restart(domain: &str) -> Result<()> {
    let privilege = || {
        Error::new(
            503,
            "PRIVILEGE_HELPER_UNAVAILABLE",
            "无法应用本地域名，请检查系统授权",
        )
    };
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
    Ok(())
}
