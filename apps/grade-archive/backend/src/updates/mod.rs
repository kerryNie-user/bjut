mod manifest;
#[cfg(test)]
mod tests;
mod transfer;

use crate::{App, Error, Result, Value, error::Input, json, platform};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use manifest::{Package, Signed, version};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::Ordering,
    time::Duration,
};

const CURRENT: &str = env!("CARGO_PKG_VERSION");
fn invalid() -> Error {
    Error::new(
        422,
        "UPDATE_INVALID",
        "更新签名或安装包校验失败，请重新检查更新",
    )
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    checked: Option<String>,
    auto_install: bool,
    prompted: Option<String>,
    latest: Option<Signed>,
    ready: Option<Signed>,
}

#[derive(Default)]
struct Progress {
    phase: Option<&'static str>,
    error: Option<String>,
    received: u64,
}

pub struct Updates {
    folder: PathBuf,
    state: Mutex<Saved>,
    progress: Mutex<Progress>,
}

#[derive(Clone, Copy)]
enum Task {
    Check,
    Daily,
    Download,
    Install,
}

impl Updates {
    pub fn new(folder: PathBuf) -> Self {
        let mut state: Saved = fs::read(folder.join("state.json"))
            .ok()
            .filter(|bytes| bytes.len() < 160_000)
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if state.latest.as_ref().is_some_and(|s| s.verify().is_err()) {
            state.latest = None;
            state.checked = None;
        }
        if let Some(saved) = &state.ready {
            let package = saved.verify().ok();
            if !package
                .as_ref()
                .is_some_and(|p| p.newer() && p.validate(&folder.join(&p.asset.name)).is_ok())
            {
                if let Some(p) = package {
                    let _ = fs::remove_file(folder.join(p.asset.name));
                }
                state.ready = None;
                let _ = save(&folder, &state);
            }
        }
        Self {
            folder,
            state: Mutex::new(state),
            progress: Mutex::new(Progress::default()),
        }
    }

    fn edit(&self, change: impl FnOnce(&mut Saved)) -> Result<()> {
        let mut state = self.state.lock();
        let mut next = state.clone();
        change(&mut next);
        save(&self.folder, &next)?;
        *state = next;
        Ok(())
    }

    fn view(&self) -> Value {
        let state = self.state.lock().clone();
        let latest = state
            .latest
            .and_then(|s| s.verify().ok())
            .filter(Package::newer);
        let ready = state
            .ready
            .and_then(|s| s.verify().ok())
            .filter(Package::newer);
        let progress = self.progress.lock();
        json!({"current":CURRENT,"autoInstall":state.auto_install,"latest":latest.as_ref().map(|p|&p.version),
          "size":latest.map(|p|p.asset.size).unwrap_or_default(), "ready":ready.map(|p|p.version),
          "checkedAt":state.checked, "phase":progress.phase.unwrap_or("idle"),
          "received":progress.received,"error":progress.error})
    }

    fn begin(&self, task: Task) -> Result<()> {
        let mut p = self.progress.lock();
        if p.phase.is_some() {
            return Err(Error::conflict("已有更新任务在运行"));
        }
        *p = Progress {
            phase: Some(match task {
                Task::Check | Task::Daily => "checking",
                Task::Download => "downloading",
                Task::Install => "installing",
            }),
            ..Progress::default()
        };
        Ok(())
    }

    fn finish(&self, result: Result<()>) {
        *self.progress.lock() = Progress {
            error: result.err().map(|e| e.message),
            ..Progress::default()
        };
    }

    fn accept(&self, signed: Signed) -> Result<()> {
        let package = signed.verify()?;
        let old = self
            .state
            .lock()
            .latest
            .as_ref()
            .and_then(|s| s.verify().ok());
        if old.is_some_and(|prior| version(&prior.version).ok() > version(&package.version).ok()) {
            return Err(invalid());
        }
        self.edit(|s| {
            s.latest = Some(signed);
            s.checked = Some(crate::now())
        })
    }

    async fn pull(&self) -> Result<()> {
        let (signed, ready) = {
            let s = self.state.lock();
            (s.latest.clone(), s.ready.clone())
        };
        let Some(signed) = signed else {
            return Err(Error::conflict("请先检查更新"));
        };
        let package = signed.verify()?;
        if !package.newer() {
            return Ok(());
        }
        let old = ready.and_then(|s| s.verify().ok());
        if old.as_ref() == Some(&package)
            && package
                .validate(&self.folder.join(&package.asset.name))
                .is_ok()
        {
            return Ok(());
        }
        self.progress.lock().phase = Some("downloading");
        transfer::download(self, &package).await?;
        self.edit(|s| s.ready = Some(signed))?;
        if let Some(old) = old.filter(|p| p.asset.name != package.asset.name) {
            let _ = fs::remove_file(self.folder.join(old.asset.name));
        }
        Ok(())
    }

    // 安装只读已下载并签名的本地清单，离线也能安装。请求不接受路径或 URL。
    fn verified(&self, expected: &str) -> Result<PathBuf> {
        let saved = self
            .state
            .lock()
            .ready
            .clone()
            .ok_or_else(|| Error::conflict("请先下载更新"))?;
        let package = saved.verify()?;
        if !package.newer() || package.version != expected {
            return Err(Error::conflict("安装版本已变化，请重新确认"));
        }
        let path = self.folder.join(package.asset.name.as_str());
        if let Err(error) = package.validate(&path) {
            self.edit(|s| {
                s.ready = None;
            })?;
            return Err(error);
        }
        Ok(path)
    }
}

fn save(folder: &Path, state: &Saved) -> Result<()> {
    platform::atomic_write(&folder.join("state.json"), &serde_json::to_vec(state)?)
}

async fn execute(app: &App, task: Task, expected: &str) -> Result<()> {
    let manager = &app.updates;
    if matches!(task, Task::Daily | Task::Check) {
        manager.accept(transfer::check().await?)?;
    }
    if matches!(task, Task::Daily | Task::Download) {
        manager.pull().await?;
    }
    if matches!(task, Task::Install) {
        let path = manager.verified(expected)?;
        if app.academics.busy()
            || app.learning.busy()
            || app.network.busy()
            || app.restarting.load(Ordering::Acquire)
        {
            return Err(Error::conflict(
                "正在同步、联网或下载，请等待任务结束后再安装",
            ));
        }
        platform::install_update(&path).await?;
        // 安装器接管后，新进程会立刻显示新版本。用户取消时保留已下载的包。
        tokio::time::sleep(Duration::from_secs(120)).await;
        return Err(Error::conflict("尚未完成安装，可重新打开安装器"));
    }
    Ok(())
}

fn run(app: App, task: Task, expected: String) -> Result<()> {
    app.updates.begin(task)?;
    tokio::spawn(async move {
        let result = execute(&app, task, &expected).await;
        app.updates.finish(result);
    });
    Ok(())
}

pub async fn automatic(app: &App) -> Result<()> {
    app.updates.begin(Task::Daily)?;
    let result = execute(app, Task::Daily, "").await;
    app.updates.finish(result.clone());
    result?;
    let v = app.updates.view();
    if let Some(version) = v["ready"].as_str()
        && v["latest"] == version
        && v["autoInstall"] == true
        && app.updates.state.lock().prompted.as_deref() != Some(version)
    {
        if app.academics.busy() || app.learning.busy() || app.network.busy() {
            return Err(Error::conflict("本机正在执行其他任务"));
        }
        // A dismissal belongs to the user. Never repeatedly launch the same installer.
        app.updates
            .edit(|s| s.prompted = Some(version.to_owned()))?;
        run(app.clone(), Task::Install, version.to_owned())?;
    }
    Ok(())
}

pub fn routes() -> Router<App> {
    Router::new()
        .route(
            "/api/updates/automatic",
            post(|State(app): State<App>, Input(body): Input| async move {
                let enabled = body["enabled"]
                    .as_bool()
                    .ok_or_else(|| Error::invalid("自动安装设置无效"))?;
                app.updates.edit(|s| s.auto_install = enabled)?;
                Ok::<_, Error>(Json(app.updates.view()))
            }),
        )
        .route(
            "/api/updates",
            get(|State(app): State<App>| async move { Json(app.updates.view()) }),
        )
        .route(
            "/api/updates/check",
            post(|State(app): State<App>| async move {
                run(app, Task::Check, String::new()).map(|_| StatusCode::ACCEPTED)
            }),
        )
        .route(
            "/api/updates/download",
            post(|State(app): State<App>| async move {
                if app.updates.view()["latest"].is_null() {
                    return Err(Error::conflict("没有可下载的新版本"));
                }
                run(app, Task::Download, String::new()).map(|_| StatusCode::ACCEPTED)
            }),
        )
        .route(
            "/api/updates/install",
            post(|State(app): State<App>, Input(data): Input| async move {
                let expected = data["version"]
                    .as_str()
                    .ok_or_else(|| Error::invalid("请确认安装版本"))?;
                if app.updates.view()["ready"] != expected {
                    return Err(Error::conflict("请先下载要安装的版本"));
                }
                run(app, Task::Install, expected.to_owned()).map(|_| StatusCode::ACCEPTED)
            }),
        )
}
