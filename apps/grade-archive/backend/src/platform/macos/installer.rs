use crate::{Error, Result, Value, platform, settings};
use reqwest::{Client, redirect::Policy};
use std::{
    fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::time::sleep;

const LABEL: &str = "cn.local.grade-archive";
const LEGACY: &str = "cn.edu.bjut.network.autologin";
const LOCAL: &str = "http://127.0.0.1:4319";
const DOMAIN_FILE: &str = "/Library/Application Support/BJUTApp/domain";
const HELPER: &str = "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain";

fn message(text: impl Into<String>) -> Error {
    Error::new(500, "INSTALL_FAILED", text)
}
fn xml(path: &Path) -> String {
    path.to_string_lossy()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
fn plist(support: &Path) -> String {
    let dir = xml(support);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{dir}/app/bjut-server</string></array>
<key>WorkingDirectory</key><string>{dir}/app</string>
<key>EnvironmentVariables</key><dict>
<key>GRADE_ARCHIVE_SERVE_STATIC</key><string>1</string>
</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>{dir}/server.log</string>
<key>StandardErrorPath</key><string>{dir}/server-error.log</string>
</dict></plist>
"#
    )
}
fn domain_name(text: &str) -> Result<String> {
    let domain = text.trim();
    if domain.is_empty() {
        return Ok("bjut.com".into());
    }
    settings::domain(domain).map_err(|_| message("已安装的本地域名无效"))
}
fn path(p: &Path) -> Result<&str> {
    p.to_str().ok_or_else(|| message("安装路径无效"))
}
async fn loaded(service: &str) -> Result<bool> {
    let result = platform::output(
        platform::command("/bin/launchctl").args(["print", service]),
        10,
    )
    .await?;
    match result.status.code() {
        Some(0) => Ok(true),
        Some(3 | 113) => Ok(false),
        _ => Err(message("无法查询本机服务")),
    }
}
async fn launch(args: &[&str]) -> Result<()> {
    platform::run("/bin/launchctl", args, 15)
        .await
        .map(|_| ())
        .map_err(|_| message("无法更新登录启动项"))
}
async fn unload(service: &str) -> Result<()> {
    if !loaded(service).await? {
        return Ok(());
    }
    launch(&["bootout", service]).await?;
    for _ in 0..150 {
        sleep(Duration::from_millis(100)).await;
        if !loaded(service).await? {
            return Ok(());
        }
    }
    Err(message("旧服务尚未退出，请稍后重试"))
}
async fn local_only(domain: &str) -> bool {
    let Ok(Ok(mut hosts)) = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::lookup_host((domain, 80)),
    )
    .await
    else {
        return false;
    };
    let mut addresses = hosts.by_ref().peekable();
    addresses.peek().is_some() && addresses.all(|a| a.ip() == Ipv4Addr::LOCALHOST)
}
async fn setup_domain(resources: &Path, domain: &str) -> Result<()> {
    if Path::new(DOMAIN_FILE).exists()
        && Path::new(HELPER).exists()
        && loaded("system/cn.local.grade-archive-http").await?
        && local_only(domain).await
    {
        return Ok(());
    }
    // Only the signed installer contains this payload. No user-entered paths
    // or domain strings are interpolated into the privileged shell command.
    let script = fs::read_to_string(resources.join("configure-domain.sh"))?;
    let escaped = script.replace('\\', r"\\").replace('"', r#"\""#);
    platform::run(
        "/usr/bin/osascript",
        &[
            "-e",
            &format!("do shell script \"{escaped}\" with administrator privileges"),
        ],
        300,
    )
    .await
    .map_err(|_| message("未能配置本地域名，请允许系统授权并检查 80 端口是否空闲"))?;
    Ok(())
}
fn active(learning: &Value, runs: &Value, network: &Value) -> bool {
    learning["busy"] == true
        || matches!(
            learning["job"]["state"].as_str(),
            Some("running" | "paused" | "pausing" | "cancelling")
        )
        || runs[0]["status"] == "running"
        || network["authenticating"] == true
}
async fn idle(http: &Client) -> Result<()> {
    let read = |key: &'static str| async move {
        http.get(format!("{LOCAL}/api/{key}"))
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await
    };
    let (learning, runs, network) =
        match tokio::try_join!(read("learning"), read("sync-runs"), read("network")) {
            Ok(values) => values,
            Err(e) if e.is_connect() => return Ok(()),
            Err(_) => return Err(message("暂时无法确认旧服务是否空闲，请稍后重试")),
        };
    if active(&learning, &runs, &network) {
        return Err(message("正在同步、联网或下载，请等待任务结束后再安装"));
    }
    Ok(())
}
async fn ready(http: &Client, domain: &str, index: &[u8]) -> Result<()> {
    // Connect only to loopback, even while macOS refreshes its hosts cache.
    let check = || async {
        let direct = http
            .get(format!("{LOCAL}/"))
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        let proxy = http
            .get("http://127.0.0.1/")
            .header("host", domain)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        let health = http
            .get("http://127.0.0.1/api/health")
            .header("host", domain)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?;
        Ok::<_, reqwest::Error>(direct == index && proxy == index && health["status"] == "ok")
    };
    for _ in 0..50 {
        if check().await.unwrap_or(false) && local_only(domain).await {
            return Ok(());
        }
        sleep(Duration::from_millis(300)).await;
    }
    Err(message(format!(
        "无法通过 {domain} 打开本机服务，请检查端口 80 和 4319"
    )))
}

struct Change {
    destination: PathBuf,
    backup: Option<PathBuf>,
}
struct Upgrade<'a> {
    stage: &'a Path,
    changes: Vec<Change>,
}
impl<'a> Upgrade<'a> {
    fn new(stage: &'a Path) -> Self {
        Self {
            stage,
            changes: Vec::new(),
        }
    }
    fn replace(&mut self, source: Option<&str>, destination: PathBuf) -> Result<()> {
        let backup = if destination.try_exists()? {
            let backup = self.stage.join(format!("old-{}", self.changes.len()));
            fs::rename(&destination, &backup)?;
            Some(backup)
        } else {
            None
        };
        self.changes.push(Change {
            destination: destination.clone(),
            backup,
        });
        if let Some(source) = source {
            fs::rename(self.stage.join(source), destination)?;
        }
        Ok(())
    }
    fn restore(&mut self) -> Result<()> {
        for (i, change) in self.changes.iter().rev().enumerate() {
            if change.destination.try_exists()? {
                fs::rename(&change.destination, self.stage.join(format!("failed-{i}")))?;
            }
            if let Some(old) = &change.backup {
                fs::rename(old, &change.destination)?;
            }
        }
        self.changes.clear();
        Ok(())
    }
}
fn same_helper(old: &Path, new: &Path) -> bool {
    let marker = "Contents/Resources/build.sha256";
    old.join("Contents/MacOS/BJUTWifiHelper").is_file()
        && fs::read(new.join(marker))
            .is_ok_and(|next| fs::read(old.join(marker)).is_ok_and(|prior| prior == next))
        && fs::read_to_string(old.join("Contents/Info.plist")).is_ok_and(|s| {
            s.contains("<key>LSUIElement</key>")
                && re!(r"<key>LSUIElement</key>\s*<true\s*/>").is_match(&s)
        })
}
async fn verify(file: &Path) -> Result<()> {
    platform::run(
        "/usr/bin/codesign",
        &["--verify", "--strict", path(file)?],
        30,
    )
    .await
    .map_err(|_| message("程序签名检查失败，请重新下载安装包"))?;
    Ok(())
}
async fn prepare(resources: &Path, support: &Path, stage: &Path) -> Result<Vec<u8>> {
    let archive = resources.join("runtime.tar");
    platform::run(
        "/usr/bin/tar",
        &["-xf", path(&archive)?, "-C", path(stage)?],
        60,
    )
    .await
    .map_err(|_| message("无法读取安装包"))?;
    #[cfg(all(feature = "protected-ui", not(test)))]
    crate::protected_ui::Site::verify_package(&stage.join("app/dist"))
        .map_err(|_| message("安装包网页资源校验失败"))?;
    let index = fs::read(stage.join("app/dist/index.html"))?;
    let server = stage.join("app/bjut-server");
    fs::copy(std::env::current_exe()?, &server)?;
    for file in [
        server,
        stage.join("app/BJUT.app"),
        stage.join("network/network-watch"),
        stage.join("network/BJUT Wi-Fi.app"),
    ] {
        verify(&file).await?;
    }
    let target = stage.join("agent.plist");
    platform::atomic_write(&target, plist(support).as_bytes())?;
    platform::run("/usr/bin/plutil", &["-lint", path(&target)?], 10).await?;
    platform::run(
        "/bin/sh",
        &["-n", path(&resources.join("configure-domain.sh"))?],
        10,
    )
    .await?;
    Ok(index)
}
// 先把安装器复制到磁盘再退出挂载，交给 LaunchServices 独立运行，重启服务时不会中断安装。
pub async fn install_update(image: &Path) -> Result<()> {
    let directory = image.parent().ok_or_else(Error::internal)?;
    let mount = tempfile::tempdir()?;
    let target = directory.join("安装 BJUT.app");
    if target.exists() {
        fs::remove_dir_all(&target)?;
    }
    platform::run(
        "/usr/bin/hdiutil",
        &[
            "attach",
            "-readonly",
            "-nobrowse",
            "-mountpoint",
            path(mount.path())?,
            path(image)?,
        ],
        90,
    )
    .await
    .map_err(|_| message("无法打开更新镜像"))?;
    let app = mount.path().join("安装 BJUT.app");
    let copied = platform::run("/usr/bin/ditto", &[path(&app)?, path(&target)?], 90).await;
    let detached = platform::run("/usr/bin/hdiutil", &["detach", path(mount.path())?], 30).await;
    if detached.is_err() {
        let _ = mount.keep();
    }
    copied.map_err(|_| message("无法准备安装器"))?;
    platform::run(
        "/usr/bin/codesign",
        &["--verify", "--deep", "--strict", path(&target)?],
        30,
    )
    .await
    .map_err(|_| message("安装器验证失败，请重新下载"))?;
    platform::run(
        "/usr/bin/open",
        &["-n", path(&target)?, "--args", "--update"],
        30,
    )
    .await
    .map_err(|_| message("无法启动安装器"))?;
    Ok(())
}

pub async fn install(resources: &Path, mode: &str) -> Result<()> {
    let uid = platform::run("/usr/bin/id", &["-u"], 5).await?;
    if uid == "0" {
        return Err(message("请在当前 Mac 用户下运行安装器"));
    }
    let user = format!("gui/{uid}");
    let service = format!("{user}/{LABEL}");
    let support = platform::data_dir("GradeArchive");
    let network = platform::data_dir("BJUT Network");
    let agents = platform::home().join("Library/LaunchAgents");
    let agent = agents.join(format!("{LABEL}.plist"));
    let domain = match fs::read_to_string(DOMAIN_FILE) {
        Ok(s) => domain_name(&s)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "bjut.com".into(),
        Err(e) => return Err(e.into()),
    };
    println!("正在检查 BJUT 运行环境");
    if mode == "--verify-bundle" {
        let stage = tempfile::tempdir()?;
        prepare(resources, &support, stage.path()).await?;
        return Ok(());
    }
    for folder in [&support, &network, &agents] {
        fs::create_dir_all(folder)?;
    }
    // A second installer cannot replace files during an unfinished upgrade.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(support.join(".installer.lock"))?;
    lock.try_lock()
        .map_err(|_| message("已有安装任务正在进行"))?;
    let stage = tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(&support)?;
    let index = prepare(resources, &support, stage.path()).await?;
    let http = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_millis(1500))
        .build()?;
    let was_running = loaded(&service).await?;
    if was_running {
        idle(&http).await?;
    }
    println!("正在配置本机地址 {domain}");
    setup_domain(resources, &domain).await?;
    let old_helper = network.join("BJUT Wi-Fi.app");
    let keep_helper = same_helper(&old_helper, &stage.path().join("network/BJUT Wi-Fi.app"))
        && verify(&old_helper).await.is_ok();
    println!("正在注册登录启动项");
    if was_running {
        idle(&http).await?;
        unload(&service).await?;
    }
    let mut upgrade = Upgrade::new(stage.path());
    let result = async {
        upgrade.replace(Some("app"), support.join("app"))?;
        upgrade.replace(Some("agent.plist"), agent.clone())?;
        if support.join("node").is_file() {
            upgrade.replace(None, support.join("node"))?;
        }
        for file in ["network-watch", "network-watch.sha256"] {
            upgrade.replace(Some(&format!("network/{file}")), network.join(file))?;
        }
        if !keep_helper {
            upgrade.replace(Some("network/BJUT Wi-Fi.app"), old_helper)?;
        }
        launch(&["enable", &service]).await?;
        launch(&["bootstrap", &user, path(&agent)?]).await?;
        println!("正在启动并检查本地服务");
        ready(&http, &domain, &index).await?;
        unload(&format!("{user}/{LEGACY}")).await?;
        let legacy = agents.join(format!("{LEGACY}.plist"));
        if legacy.exists() {
            fs::remove_file(legacy)?;
        }
        Ok::<_, Error>(())
    }
    .await;
    if let Err(error) = result {
        let rollback = async {
            unload(&service).await?;
            upgrade.restore()?;
            if was_running {
                launch(&["bootstrap", &user, path(&agent)?]).await?;
            }
            Ok::<_, Error>(())
        }
        .await;
        if rollback.is_err() {
            let saved = stage.keep();
            return Err(message(format!(
                "服务更新失败，已保留恢复目录 {}",
                saved.display()
            )));
        }
        return Err(error);
    }
    if mode == "--install" {
        println!("正在打开 {domain}");
        platform::run("/usr/bin/open", &[&format!("http://{domain}/")], 15)
            .await
            .map_err(|_| message(format!("安装完成，请在浏览器打开 http://{domain}/")))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json;
    #[test]
    fn local_name_default_and_custom() {
        assert_eq!(domain_name("").unwrap(), "bjut.com");
        assert_eq!(domain_name("Grades.Local\n").unwrap(), "grades.local");
        for value in [
            "http://outside.test",
            "127.0.0.1",
            "1.2",
            "bad..example",
            "unused.b\nopen",
            "_svc.local",
        ] {
            assert!(domain_name(value).is_err())
        }
    }
    #[test]
    fn native_agent_escapes_paths_and_has_no_secrets() {
        let v = plist(Path::new("/Library/Student & Staff"));
        assert!(v.contains("Student &amp; Staff/app/bjut-server</string>"));
        assert!(v.contains("<key>KeepAlive</key><true/>"));
        assert!(v.contains("<key>RunAtLoad</key><true/>"));
        for word in ["password", "cookie", "node", "dist-server", "token"] {
            assert!(!v.to_lowercase().contains(word))
        }
    }
    #[test]
    fn rollback_reinstates_all_old_files_without_touching_data() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let stage = dir.join("stage");
        fs::create_dir(&stage).unwrap();
        fs::write(dir.join("grades.sqlite"), b"grades").unwrap();
        fs::write(dir.join("app"), b"old").unwrap();
        fs::write(dir.join("node"), b"legacy").unwrap();
        fs::write(stage.join("app"), b"new").unwrap();
        fs::write(stage.join("helper"), b"helper").unwrap();
        let mut change = Upgrade::new(&stage);
        change.replace(Some("app"), dir.join("app")).unwrap();
        change.replace(Some("helper"), dir.join("helper")).unwrap();
        change.replace(None, dir.join("node")).unwrap();
        assert!(
            change
                .replace(Some("missing"), dir.join("agent.plist"))
                .is_err()
        );
        assert_eq!(fs::read(dir.join("app")).unwrap(), b"new");
        change.restore().unwrap();
        assert_eq!(fs::read(dir.join("app")).unwrap(), b"old");
        assert_eq!(fs::read(dir.join("node")).unwrap(), b"legacy");
        assert!(!dir.join("helper").exists());
        assert_eq!(fs::read(dir.join("grades.sqlite")).unwrap(), b"grades");
    }
    #[test]
    fn installation_waits_for_work() {
        for state in ["running", "paused", "pausing", "cancelling"] {
            assert!(active(
                &json!({"job":{"state":state}}),
                &json!([]),
                &json!({})
            ))
        }
        assert!(active(
            &json!({}),
            &json!([{"status":"running"}]),
            &json!({})
        ));
        assert!(active(
            &json!({}),
            &json!([]),
            &json!({"authenticating":true})
        ));
        assert!(!active(&json!({"busy":false}), &json!([]), &json!({})));
    }
    #[test]
    fn upgrade_detects_old_foreground_helper() {
        let temp = tempfile::tempdir().unwrap();
        let fixture = temp.path();
        fs::create_dir_all(fixture.join("Contents/MacOS")).unwrap();
        fs::create_dir_all(fixture.join("Contents/Resources")).unwrap();
        fs::write(fixture.join("Contents/MacOS/BJUTWifiHelper"), "exe").unwrap();
        fs::write(fixture.join("Contents/Resources/build.sha256"), "marker").unwrap();
        let info = fixture.join("Contents/Info.plist");
        fs::write(&info, "<dict></dict>").unwrap();
        assert!(!same_helper(fixture, fixture));
        fs::write(&info, "<dict><key>LSUIElement</key>\n<true/></dict>").unwrap();
        assert!(same_helper(fixture, fixture));
    }
}
