// A local service owns the schedule. Opening a second browser tab never starts another batch.
use crate::{App, Error, Result, Value, academic, campus, digest, json, learning, updates};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::{DateTime, Local, NaiveTime, TimeZone};
use parking_lot::Mutex;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use std::{sync::Arc, time::Duration};

const RETRY: i64 = 3600;
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Task {
    Grades,
    Rankings,
    Timetable,
    Exams,
    Plan,
    Enrolled,
    Rooms,
    Mail,
    Billing,
    Devices,
    Learning,
    Homework,
    OnlineExams,
    Update,
}
use crate::accounts::Service as Login;
use Task::*;
const SCHOOL: &[Task] = &[Grades, Rankings, Timetable, Exams, Plan, Enrolled, Rooms];
const ONLINE: &[Task] = &[Learning, Homework, OnlineExams];
impl Task {
    fn label(self) -> &'static str {
        match self {
            Grades => "成绩",
            Rankings => "排名",
            Timetable => "课表",
            Exams => "考试",
            Plan => "培养方案",
            Enrolled => "已选课表",
            Rooms => "教室信息",
            Mail => "邮箱",
            Billing => "网络套餐",
            Devices => "在线设备",
            Learning => "学习通课程",
            Homework => "作业",
            OnlineExams => "学习通考试",
            Update => "软件更新",
        }
    }
    fn group(self) -> u8 {
        match self {
            Mail => 1,
            Billing | Devices => 4,
            Learning | Homework | OnlineExams => 2,
            Update => 3,
            _ => 0,
        }
    }
}

#[derive(Default, Clone, Serialize)]
struct Progress {
    id: String,
    running: bool,
    total: usize,
    completed: usize,
    current: &'static str,
    failed: Vec<&'static str>,
    updated: Vec<Task>,
    finished: i64,
    attention: bool,
    #[serde(rename = "rankingsDenied")]
    rankings_denied: bool,
}
#[derive(Default)]
pub struct Service {
    gate: Arc<tokio::sync::Mutex<()>>,
    progress: Mutex<Progress>,
}
impl Service {
    pub fn running(&self) -> bool {
        self.gate.try_lock().is_err()
    }
    fn view(&self) -> Json<Value> {
        Json(json!(self.progress.lock().clone()))
    }
}

pub fn routes() -> Router<App> {
    Router::new()
        .route(
            "/api/sync/status",
            get(|State(s): State<App>| async move { s.schedule.view() }),
        )
        .route(
            "/api/sync/all",
            post(|State(s): State<App>| async move {
                launch(&s, true)?;
                Ok::<_, Error>(s.schedule.view())
            }),
        )
}

pub fn school_scope(s: &App) -> Result<String> {
    Ok(digest(serde_json::to_vec(&(
        s.db.username()?,
        s.db.base()?,
        s.db.get("login_revision")?,
    ))?))
}

pub fn retry_campus(app: &App) -> Result<()> {
    for scope in [
        Some(school_scope(app)?),
        Login::My.scope(app)?,
        Login::Network.scope(app)?,
    ]
    .into_iter()
    .flatten()
    {
        app.db.lock().execute(
            "UPDATE refresh_state SET retry_at=0 WHERE scope=? AND retry_at IS NOT NULL",
            [&scope],
        )?;
    }
    app.reschedule.notify_one();
    Ok(())
}

fn latest_slot<T: TimeZone>(now: &DateTime<T>, time: NaiveTime) -> i64 {
    let tz = now.timezone();
    let date = now.date_naive();
    for offset in 0..=2 {
        let start = (date - chrono::Duration::days(offset)).and_time(time);
        // If a DST jump skipped the configured minute, use the first valid instant afterwards.
        let Some(at) = (0..=180).find_map(|m| {
            tz.from_local_datetime(&(start + chrono::Duration::minutes(m)))
                .earliest()
        }) else {
            continue;
        };
        if at <= *now {
            return at.timestamp();
        }
    }
    now.timestamp() - 86400
}

fn due(app: &App, owner: &str, task: Task, slot: i64, now: i64) -> Result<bool> {
    let last: Option<(Option<i64>, Option<i64>)> = app
        .db
        .lock()
        .query_row(
            "SELECT succeeded_at,retry_at FROM refresh_state WHERE scope=? AND task=?",
            params![owner, format!("{task:?}")],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (ok, retry) = last.unwrap_or_default();
    // A failed manual refresh also needs a retry. A restart must not erase its backoff.
    Ok(if let Some(at) = retry {
        now >= at || at - RETRY < slot
    } else {
        ok.is_none_or(|t| t < slot)
    })
}
fn record(app: &App, owner: &str, task: Task, success: bool, at: i64) -> Result<()> {
    app.db.lock().execute(
        "INSERT INTO refresh_state(scope,task,succeeded_at,retry_at) VALUES(?,?,?,?)
         ON CONFLICT(scope,task) DO UPDATE SET succeeded_at=coalesce(excluded.succeeded_at,succeeded_at),retry_at=excluded.retry_at",
        params![owner, format!("{task:?}"), success.then_some(at), (!success).then_some(at + RETRY)]
    )?;
    Ok(())
}
pub fn record_grades(app: &App, complete: bool) -> Result<()> {
    let owner = school_scope(app)?;
    let now = Local::now().timestamp();
    record(app, &owner, Grades, true, now)?;
    record(app, &owner, Rankings, complete, now)
}

type Work = Vec<(String, Task)>;
fn pending(app: &App, force: bool) -> Result<Work> {
    let now = Local::now();
    let time = NaiveTime::parse_from_str(&app.db.setting("sync_time", "08:30")?, "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(8, 30, 0).unwrap());
    let slot = latest_slot(&now, time);
    let mut queue = Vec::new();
    let mut add = |scope: String, tasks: &[Task]| -> Result<()> {
        for &task in tasks {
            if force || due(app, &scope, task, slot, now.timestamp())? {
                queue.push((scope.clone(), task));
            }
        }
        Ok(())
    };
    if !app.db.username()?.is_empty() {
        add(school_scope(app)?, SCHOOL)?;
    }
    if let Some(owner) = Login::My.scope(app)? {
        add(owner, &[Mail])?;
    }
    if let Some(owner) = Login::Network.scope(app)? {
        add(owner, &[Billing, Devices])?;
    }
    if let Ok(Some(owner)) = app.learning.saved_scope() {
        add(owner, ONLINE)?;
    }
    add(env!("CARGO_PKG_VERSION").into(), &[Update])?;
    Ok(queue)
}

async fn execute(app: &App, task: Task, owner: &str) -> Result<()> {
    match task {
        Update => updates::automatic(app).await,
        Learning | Homework | OnlineExams => {
            if app.learning.saved_scope()?.as_deref() != Some(owner) {
                return Err(Error::missing());
            }
            learning::refresh(app.clone(), task).await
        }
        Mail | Billing | Devices => {
            let login = if task == Mail {
                Login::My
            } else {
                Login::Network
            };
            if login.scope(app)?.as_deref() != Some(owner) {
                return Err(login.missing());
            }
            campus::refresh_account(app.clone(), task).await
        }
        _ => {
            if school_scope(app)? != owner {
                return Err(Error::missing());
            }
            academic::refresh(app.clone(), task).await
        }
    }
}

async fn process(app: &App, queue: Work) {
    let mut skip = None;
    for (owner, task) in queue {
        if app.shutdown.is_cancelled() {
            break;
        }
        app.schedule.progress.lock().current = task.label();
        let skipped = skip == Some(task.group());
        let result = if skipped {
            Err(Error::missing())
        } else {
            execute(app, task, &owner).await
        };
        let attention = !skipped
            && result.as_ref().is_err_and(|e| {
                matches!(
                    e.code,
                    "AUTHENTICATION_FAILED"
                        | "MISSING_CREDENTIALS"
                        | "WEBVPN_REQUIRED"
                        | "WEBVPN_EXPIRED"
                        | "WEBVPN_ACCOUNT"
                )
            });
        if attention || task == Learning && result.is_err() {
            skip = Some(task.group());
        }
        let saved = record(app, &owner, task, result.is_ok(), Local::now().timestamp());
        let mut progress = app.schedule.progress.lock();
        progress.completed += 1;
        if result.is_err() || saved.is_err() {
            progress.failed.push(task.label());
        }
        progress.rankings_denied |= result.as_ref().is_err_and(|e| e.code == "RANKINGS_DENIED");
        if result.is_ok()
            || result
                .as_ref()
                .is_err_and(|e| matches!(e.code, "RANKINGS_INCOMPLETE" | "RANKINGS_DENIED"))
        {
            progress.updated.push(task);
        }
        progress.attention |= attention;
    }
}

fn launch(app: &App, force: bool) -> Result<()> {
    let Ok(gate) = app.schedule.gate.clone().try_lock_owned() else {
        return Ok(());
    };
    let queue = pending(app, force)?;
    if queue.is_empty() {
        return Ok(());
    }
    *app.schedule.progress.lock() = Progress {
        id: uuid::Uuid::new_v4().to_string(),
        total: queue.len(),
        running: true,
        current: queue[0].1.label(),
        ..Default::default()
    };
    if queue
        .iter()
        .any(|(_, task)| task != &Update && !ONLINE.contains(task))
    {
        app.network.mark_check();
    }
    let app = app.clone();
    tokio::spawn(async move {
        let service = app.clone();
        let result = tokio::spawn(async move { process(&service, queue).await }).await;
        app.academics.release_session();
        {
            let mut p = app.schedule.progress.lock();
            if result.is_err() {
                let name = p.current;
                p.failed.push(name);
            }
            p.running = false;
            p.finished = Local::now().timestamp();
            p.current = "";
        }
        drop(gate);
        app.reschedule.notify_one();
    });
    Ok(())
}

pub fn start(app: App) {
    tokio::spawn(async move {
        // Reopen a saved learning session after restart even when this slot is already complete.
        if let Ok(Some(scope)) = app.learning.saved_scope()
            && let Ok(queue) = pending(&app, false)
            && !queue.iter().any(|(_, task)| *task == Learning)
            && app
                .db
                .lock()
                .query_row(
                    "SELECT retry_at IS NULL FROM refresh_state WHERE scope=? AND task='Learning'",
                    [&scope],
                    |r| r.get::<_, bool>(0),
                )
                .unwrap_or(false)
            && execute(&app, Learning, &scope).await.is_err()
        {
            let _ = record(&app, &scope, Learning, false, Local::now().timestamp());
        }
        loop {
            let _ = launch(&app, false);
            let now = Local::now().timestamp();
            let retry = app
                .db
                .lock()
                .query_row(
                    "SELECT min(retry_at) FROM refresh_state WHERE retry_at>?",
                    [now],
                    |r| r.get::<_, Option<i64>>(0),
                )
                .ok()
                .flatten();
            let delay = (60 - now.rem_euclid(60)).min(retry.map_or(60, |v| v - now));
            tokio::select! {
                _ = app.shutdown.cancelled() => break,
                _ = app.reschedule.notified() => (),
                _ = tokio::time::sleep(Duration::from_secs(delay.max(1) as u64)) => (),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, fixture};

    #[test]
    fn latest_local_slot_handles_before_at_after_and_year_boundary() {
        let time = NaiveTime::from_hms_opt(8, 30, 0).unwrap();
        for (date, expected) in [
            ("2027-01-01T08:29:59+08:00", "2026-12-31"),
            ("2027-01-01T08:30:00+08:00", "2027-01-01"),
            ("2027-01-01T20:40:59+08:00", "2027-01-01"),
        ] {
            let now = DateTime::parse_from_rfc3339(date).unwrap();
            assert_eq!(
                latest_slot(&now, time),
                DateTime::parse_from_rfc3339(&format!("{expected}T08:30:00+08:00"))
                    .unwrap()
                    .timestamp()
            );
        }
    }
    #[test]
    fn resume_only_missing_items_and_preserve_one_hour_backoff_after_restart() {
        let (folder, app) = fixture();
        record(&app, "a", Grades, true, 120).unwrap();
        record(&app, "a", Exams, false, 180).unwrap();
        drop(app);
        let app =
            crate::Server::open(folder.path().join("grades.sqlite"), folder.path().into()).unwrap();
        assert!(!due(&app, "a", Grades, 100, 4800).unwrap());
        assert!(due(&app, "a", Timetable, 100, 200).unwrap());
        assert!(due(&app, "b", Grades, 100, 200).unwrap());
        assert!(!due(&app, "a", Exams, 100, 3779).unwrap());
        assert!(due(&app, "a", Exams, 100, 3780).unwrap());
        assert!(due(&app, "a", Exams, 240, 240).unwrap());
        record(&app, "a", Exams, true, 3781).unwrap();
        assert!(!due(&app, "a", Exams, 100, 9999).unwrap());
        assert!(due(&app, "a", Grades, 130, 130).unwrap());
    }

    #[test]
    fn a_failed_ranking_does_not_refetch_successful_grades() {
        let (_tmp, app) = fixture();
        let scope = school_scope(&app).unwrap();
        record_grades(&app, false).unwrap();
        let now = Local::now().timestamp();
        assert!(!due(&app, &scope, Grades, now - 30, now + RETRY).unwrap());
        assert!(!due(&app, &scope, Rankings, now - 30, now).unwrap());
        assert!(due(&app, &scope, Rankings, now - 30, now + RETRY).unwrap());
    }
    #[test]
    fn restored_connection_only_releases_the_current_accounts_failed_items() {
        let (_dir, app) = fixture();
        app.db.set("username", "student").unwrap();
        let user = school_scope(&app).unwrap();
        let now = Local::now().timestamp();
        record(&app, &user, Grades, false, now).unwrap();
        record(&app, &user, Exams, true, now).unwrap();
        record(&app, "other", Grades, false, now).unwrap();
        retry_campus(&app).unwrap();
        assert!(due(&app, &user, Grades, now - 10, now).unwrap());
        assert!(!due(&app, &user, Exams, now - 10, now).unwrap());
        assert!(!due(&app, "other", Grades, now - 10, now).unwrap());
        assert!(due(&app, "other", Grades, now - 10, now + 3600).unwrap());
    }

    #[tokio::test]
    async fn service_logins_schedule_independently_and_reject_stale_work() {
        let (_dir, app) = fixture();
        let jobs = || {
            pending(&app, true)
                .unwrap()
                .into_iter()
                .map(|(_, t)| t)
                .collect::<Vec<_>>()
        };
        app.db.set("my_username", "same").unwrap();
        assert_eq!(jobs(), [Mail, Update]);
        let previous = Login::My.scope(&app).unwrap().unwrap();
        app.db.set("network_username", "same").unwrap();
        assert_eq!(jobs(), [Mail, Billing, Devices, Update]);
        let network = Login::Network.scope(&app).unwrap().unwrap();
        assert_ne!(network, previous);
        assert_ne!(Mail.group(), Billing.group());
        assert_ne!(Mail.group(), Grades.group());
        assert_eq!(Billing.group(), Devices.group());
        app.db.set("my_revision", "new").unwrap();
        assert_eq!(
            execute(&app, Mail, &previous).await.unwrap_err().code,
            "MISSING_CREDENTIALS"
        );
        assert_eq!(Login::Network.scope(&app).unwrap().unwrap(), network);
        app.db.set("my_username", "").unwrap();
        assert_eq!(jobs(), [Billing, Devices, Update]);
    }

    #[tokio::test]
    async fn no_credential_no_campus_request_and_one_claim_even_across_tabs() {
        let (_dir, app) = fixture();
        assert_eq!(
            pending(&app, false).unwrap(),
            vec![(env!("CARGO_PKG_VERSION").to_owned(), Update)]
        );
        record(
            &app,
            env!("CARGO_PKG_VERSION"),
            Update,
            true,
            Local::now().timestamp(),
        )
        .unwrap();
        app.db.set("username", "student").unwrap();
        for &task in SCHOOL {
            record(
                &app,
                &school_scope(&app).unwrap(),
                task,
                true,
                Local::now().timestamp(),
            )
            .unwrap();
        }
        assert!(pending(&app, false).unwrap().is_empty());
        app.db.set("login_revision", "other").unwrap();
        assert_eq!(pending(&app, false).unwrap().len(), SCHOOL.len());
        let _guard = app.schedule.gate.lock().await;
        app.schedule.progress.lock().id = "existing".into();
        for (path, method) in [("/api/sync/status", "GET"), ("/api/sync/all", "POST")] {
            let (code, data) = call(&app, path, method, json!({})).await;
            assert_eq!(code, 200);
            assert_eq!(data["id"], "existing");
        }
    }
}
