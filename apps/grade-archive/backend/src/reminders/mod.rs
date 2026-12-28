mod schedule;
#[cfg(test)]
mod tests;

use crate::{App, Error, Result, Value, error::Input, json, platform::notifications};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

const KEY: &str = "reminders.v1";

#[derive(Default)]
pub struct Service {
    changed: Notify,
    sending: Mutex<()>,
    failure: parking_lot::Mutex<Option<String>>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
struct Lead {
    minutes: u32,
    since: i64,
}
impl Lead {
    fn change(previous: Option<Lead>, next: Option<u32>, now: i64) -> Option<Self> {
        next.map(|minutes| {
            previous.filter(|v| v.minutes == minutes).unwrap_or(Self {
                minutes,
                since: now,
            })
        })
    }
}

#[derive(Default, Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
struct Preferences {
    lesson: Option<Lead>,
    exam: Option<Lead>,
}
impl Preferences {
    fn load(app: &App) -> Result<Self> {
        match app.db.get(KEY)? {
            Some(v) => Ok(serde_json::from_str(&v)?),
            None => Ok(Self::default()),
        }
    }
    fn enabled(&self) -> bool {
        self.lesson.is_some() || self.exam.is_some()
    }
    fn view(&self, issue: Option<String>) -> Json<Value> {
        Json(
            json!({"lessonMinutes":self.lesson.map(|v|v.minutes),"examMinutes":self.exam.map(|v|v.minutes),"issue":issue}),
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    lesson_minutes: Option<u32>,
    exam_minutes: Option<u32>,
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/reminders", get(read).post(save))
        .route("/api/reminders/test", post(test_notice))
}

pub(crate) fn unavailable() -> Error {
    Error::new(
        503,
        "NOTIFICATIONS_UNAVAILABLE",
        "无法连接系统通知服务，请确认已安装桌面组件并登录桌面。",
    )
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn denied() -> Error {
    Error::new(
        403,
        "NOTIFICATIONS_DENIED",
        "系统通知尚未获准，请在系统通知设置中允许 BJUT 发送通知后重试。",
    )
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn permission(value: &str) -> Result<()> {
    match value.trim() {
        "granted" => Ok(()),
        "denied" | "undetermined" => Err(denied()),
        _ => Err(unavailable()),
    }
}

async fn read(State(app): State<App>) -> Result<Json<Value>> {
    let prefs = Preferences::load(&app)?;
    let issue = if prefs.enabled() {
        // Status checks must never display a system permission prompt.
        notifications::check(false)
            .await
            .err()
            .map(|e| e.message)
            .or_else(|| app.reminders.failure.lock().clone())
    } else {
        None
    };
    Ok(prefs.view(issue))
}

async fn save(State(app): State<App>, Input(raw): Input) -> Result<Json<Value>> {
    apply(&app, raw, notifications::check).await
}

async fn apply(
    app: &App,
    raw: Value,
    check: impl AsyncFnOnce(bool) -> Result<()>,
) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请分别设置上课和考试的提醒时间，关闭时请选择不提醒");
    if raw.get("lessonMinutes").is_none() || raw.get("examMinutes").is_none() {
        return Err(invalid());
    }
    let request: Update = serde_json::from_value(raw).map_err(|_| invalid())?;
    let service = &app.reminders;
    let _guard = service.sending.lock().await;
    let old = Preferences::load(app)?;
    // Removing a reminder must work even when permission was revoked.
    let lesson = old.lesson.map(|v| v.minutes);
    let exam = old.exam.map(|v| v.minutes);
    let only_disabling = (lesson != request.lesson_minutes || exam != request.exam_minutes)
        && (request.lesson_minutes.is_none() || request.lesson_minutes == lesson)
        && (request.exam_minutes.is_none() || request.exam_minutes == exam);
    if !only_disabling && (request.lesson_minutes.is_some() || request.exam_minutes.is_some()) {
        check(true).await?;
    }
    let now = Utc::now().timestamp();
    let prefs = Preferences {
        lesson: Lead::change(old.lesson, request.lesson_minutes, now),
        exam: Lead::change(old.exam, request.exam_minutes, now),
    };
    app.db.set(KEY, &serde_json::to_string(&prefs)?)?;
    *service.failure.lock() = None;
    service.changed.notify_one();
    Ok(prefs.view(None))
}

#[derive(Serialize)]
pub(crate) struct Notice {
    id: String,
    pub(crate) title: String,
    pub(crate) body: String,
    screen: &'static str,
}

async fn test_notice(State(app): State<App>, Input(raw): Input) -> Result<Json<Value>> {
    if raw != json!({}) {
        return Err(Error::invalid("测试通知参数无效"));
    }
    let _guard = app.reminders.sending.lock().await;
    if !Preferences::load(&app)?.enabled() {
        return Err(Error::invalid("请先开启上课或考试提醒"));
    }
    notifications::send(&Notice {
        id: "bjut.test".into(),
        title: "BJUT · 测试通知".into(),
        body: "系统提醒已开启，关闭浏览器后仍可接收。".into(),
        screen: "settings",
    })
    .await?;
    *app.reminders.failure.lock() = None;
    Ok(Json(json!({"ok":true})))
}

pub(super) fn cache_tasks(db: &rusqlite::Connection, library: &str, items: &Value) -> Result<()> {
    schedule::cache_tasks(db, library, items)
}

// There is one worker per signed-in desktop session. It never starts a web sync
// and it never asks for permission. Re-read the local schedule after wake.
async fn tick(
    app: &App,
    now: i64,
    send: impl AsyncFn(&Notice) -> Result<()>,
) -> Result<Option<Duration>> {
    let service = &app.reminders;
    let _guard = service.sending.lock().await;
    let prefs = Preferences::load(app)?;
    if !prefs.enabled() {
        return Ok(None);
    }
    let library = app.learning.active_library();
    let (due, next) = schedule::due(&app.db.lock(), library.as_deref(), prefs, now)?;
    for item in due {
        if app.shutdown.is_cancelled() {
            break;
        }
        if item.owner != crate::digest(app.db.username()?)
            || item.library != app.learning.active_library()
        {
            break;
        }
        if !item.claim(&app.db.lock())? {
            continue;
        }
        if let Err(err) = send(&item.notice).await {
            item.release(&app.db.lock())?;
            return Err(err);
        }
        *service.failure.lock() = None;
    }
    Ok(Some(Duration::from_secs(next)))
}

pub fn start(app: App) {
    tokio::spawn(async move {
        loop {
            let wait = match tick(&app, Utc::now().timestamp(), notifications::send).await {
                Ok(wait) => wait,
                Err(e) => {
                    *app.reminders.failure.lock() = Some(e.message);
                    Some(Duration::from_secs(30))
                }
            };
            tokio::select! {
                _=app.shutdown.cancelled()=>break,
                _=app.reminders.changed.notified()=>(),
                _=tokio::time::sleep(wait.unwrap_or_default()),if wait.is_some()=>(),
            }
        }
    });
}
