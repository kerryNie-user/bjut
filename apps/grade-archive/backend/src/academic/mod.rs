mod classrooms;
mod enrollment;
mod exams;
mod login;
use login::session;
mod plan;
mod records;
mod session;
mod timetable;
use crate::{App, Error, Result, Value, grades, platform};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{get, post},
};
use parking_lot::Mutex;
pub use records::valid_rank;
use serde::Deserialize;
use session::Session;
use std::collections::HashMap;
use tokio::sync::broadcast;
use zeroize::Zeroizing;

#[derive(Default)]
pub struct Academic {
    rooms: classrooms::Catalog,
    logins: login::Logins,
    transcript: tokio::sync::Mutex<()>,
    enrollment: enrollment::Service,
    plan: tokio::sync::Mutex<Option<std::sync::Arc<plan::Snapshot>>>,
    pending: Mutex<HashMap<String, broadcast::Sender<Result<Value>>>>,
}
impl Academic {
    pub fn release_session(&self) {
        self.logins.clear();
    }
    pub fn credentials_changed(&self) {
        self.release_session();
        self.enrollment.invalidate();
        self.rooms.clear();
    }
    pub fn busy(&self) -> bool {
        self.enrollment.busy() || self.syncing()
    }
    pub fn syncing(&self) -> bool {
        !self.pending.lock().is_empty() || self.transcript.try_lock().is_err()
    }
}
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Term {
    term: Option<String>,
}
impl Term {
    fn validate(self) -> Result<Option<String>> {
        if self.term.as_deref().is_some_and(|s| !valid_term(s)) {
            return Err(Error::invalid("查询学期无效"));
        }
        Ok(self.term)
    }
}
fn valid_term(s: &str) -> bool {
    re!(r"^[0-9]{4}-[0-9]{4}-[12]$").is_match(s)
        && s[..4].parse::<u32>().unwrap_or_default() + 1
            == s[5..9].parse::<u32>().unwrap_or_default()
}
fn term(year: &str, semester: &str) -> Result<String> {
    let y = year.parse::<u32>().map_err(|_| Error::parse())?;
    if !(1000..=9998).contains(&y) {
        return Err(Error::parse());
    }
    let n = match semester {
        "3" => 1,
        "12" => 2,
        _ => return Err(Error::parse()),
    };
    Ok(format!("{y}-{}-{n}", y + 1))
}
fn split(code: &str) -> (&str, &str) {
    (&code[..4], if code.ends_with("-1") { "3" } else { "12" })
}
pub fn routes() -> Router<App> {
    Router::new()
        .merge(enrollment::routes())
        .route("/api/classrooms/options", post(classrooms::options))
        .route("/api/classrooms/search", post(classrooms::search))
        .route("/api/classrooms/schedule", post(classrooms::schedule))
        .route("/api/academic/plan", post(plan::view))
        .route("/api/sync", post(sync))
        .route("/api/timetable", get(timetable_view))
        .route("/api/timetable/sync", post(timetable_sync))
        .route("/api/exams", get(exams_view))
        .route("/api/exams/sync", post(exams_sync))
}
async fn timetable_view(State(s): State<App>, Query(q): Query<Term>) -> Result<Json<Value>> {
    Ok(Json(timetable::view(
        &s.db.lock(),
        q.validate()?.as_deref(),
    )?))
}
async fn exams_view(State(s): State<App>, Query(q): Query<Term>) -> Result<Json<Value>> {
    let name = s.db.username()?;
    Ok(Json(exams::view(
        &s.db.lock(),
        &name,
        q.validate()?.as_deref(),
    )?))
}
async fn timetable_sync(State(s): State<App>, Query(q): Query<Term>) -> Result<Json<Value>> {
    let term = q.validate()?;
    let key = format!(
        "timetable:{}:{}",
        s.db.username()?,
        term.as_deref().unwrap_or_default()
    );
    single(s, key, move |s| async move {
        let scope = session_scope(&s)?;
        let (session, user) = session(&s).await?;
        let latest = timetable::latest(&s.db.lock())?;
        let data = timetable::fetch(&session, term.as_deref(), latest.as_deref()).await?;
        let _guard = commit_scope(&s, &scope).await?;
        let mut db = s.db.lock();
        require_same_account(&db, &user)?;
        timetable::save(&mut db, data)
    })
    .await
    .map(Json)
}
async fn exams_sync(State(s): State<App>, Query(q): Query<Term>) -> Result<Json<Value>> {
    let term = q.validate()?;
    let key = format!(
        "exams:{}:{}",
        s.db.username()?,
        term.as_deref().unwrap_or_default()
    );
    single(s, key, move |s| async move {
        let scope = session_scope(&s)?;
        let (session, user) = session(&s).await?;
        let data = exams::fetch(&session, &user, term.as_deref()).await?;
        let _guard = commit_scope(&s, &scope).await?;
        let db = s.db.lock();
        require_same_account(&db, &user)?;
        exams::save(&db, &user, data)
    })
    .await
    .map(Json)
}
// Check the active account while holding the same connection guard as the write.
fn require_same_account(db: &rusqlite::Connection, user: &str) -> Result<()> {
    if crate::db::get(db, "username")?.as_deref() != Some(user) {
        return Err(Error::missing());
    }
    Ok(())
}
fn session_scope(s: &App) -> Result<String> {
    Ok(format!(
        "{}:{}",
        crate::scheduler::school_scope(s)?,
        s.webvpn.generation()
    ))
}
// Network reads run outside the global write lock. Recheck even if a new
// password, server or VPN session has the same username as the old one.
async fn commit_scope<'a>(app: &'a App, expected: &str) -> Result<tokio::sync::MutexGuard<'a, ()>> {
    let guard = app.account.lock().await;
    if session_scope(app)? != expected {
        return Err(Error::missing());
    }
    Ok(guard)
}

fn connection_scope(app: &App) -> Result<String> {
    Ok(format!(
        "{}:{}",
        session_scope(app)?,
        app.network.revision()
    ))
}
fn pending_key(app: &App, operation: &str) -> Result<String> {
    Ok(format!("{}:{operation}", connection_scope(app)?))
}

// Continue one in-flight refresh even when its browser tab closes.
async fn single<F, Fut>(app: App, key: String, task: F) -> Result<Value>
where
    F: FnOnce(App) -> Fut + Send + 'static,
    Fut: Future<Output = Result<Value>> + Send + 'static,
{
    let key = pending_key(&app, &key)?;
    let mut receiver = {
        let mut jobs = app.academics.pending.lock();
        if let Some(tx) = jobs.get(&key) {
            tx.subscribe()
        } else {
            let (tx, rx) = broadcast::channel(1);
            jobs.insert(key.clone(), tx.clone());
            let app = app.clone();
            tokio::spawn(async move {
                let result = tokio::spawn(task(app.clone()))
                    .await
                    .unwrap_or_else(|_| Err(Error::internal()));
                let mut jobs = app.academics.pending.lock();
                jobs.remove(&key);
                let _ = tx.send(result);
            });
            rx
        }
    };
    receiver.recv().await.map_err(|_| Error::internal())?
}
async fn sync(State(s): State<App>) -> Result<Json<Value>> {
    single(s, "grades".into(), |s| async move {
        perform(&s, None, true).await
    })
    .await
    .map(Json)
}
pub async fn initialize(s: &App, name: &str, password: &str) -> Result<()> {
    let data = (name.to_owned(), Zeroizing::new(password.to_owned()));
    let app = s.clone();
    tokio::spawn(async move { perform(&app, Some(data), true).await })
        .await
        .map_err(|_| Error::internal())??;
    Ok(())
}
async fn perform(
    s: &App,
    initial: Option<(String, Zeroizing<String>)>,
    with_rankings: bool,
) -> Result<Value> {
    let _transcript = if initial.is_some() {
        s.academics
            .transcript
            .try_lock()
            .map_err(|_| Error::conflict("教务正在同步，请稍后再试"))?
    } else {
        s.academics.transcript.lock().await
    };
    let scope = session_scope(s)?;
    let previous = s.db.username()?;
    if initial.is_some() && !previous.is_empty() && platform::has(&previous).await? {
        return Err(Error::conflict("账号已配置，请刷新页面"));
    }
    let id = s.db.lock().query_row(
        "INSERT INTO sync_runs(started_at,status) VALUES(CURRENT_TIMESTAMP,'running') RETURNING id",
        [],
        |r| r.get(0),
    )?;
    let result: Result<Value> = async {
        let (login, name) = if let Some((name, password)) = &initial {
            (
                Session::login(s, &s.db.base()?, name, password).await?,
                name.clone(),
            )
        } else {
            session(s).await?
        };
        let courses = records::fetch_transcript(&login).await?;
        let updates = if with_rankings {
            Some(records::fetch_rankings(&login, &name).await)
        } else {
            None
        };
        let _guard = commit_scope(s, &scope).await?;
        if s.db.username()? != previous {
            return Err(Error::missing());
        }
        if let Some((_, password)) = &initial {
            platform::save(&name, password).await?
        }
        let result = grades::replace(&mut s.db.lock(), id, &name, courses, updates)?;
        if with_rankings {
            crate::scheduler::record_grades(s, result["rankingsIncomplete"] != true)?;
        }
        Ok(result)
    }
    .await;
    if let Err(err) = &result {
        s.db.lock().execute("UPDATE sync_runs SET finished_at=CURRENT_TIMESTAMP,status='failed',error_code=?,error_message=? WHERE id=?",rusqlite::params![err.code,err.message,id])?;
    }
    result
}
pub async fn refresh(app: App, task: crate::scheduler::Task) -> Result<()> {
    use crate::{error::Input, json, scheduler::Task::*};
    match task {
        Grades => {
            single(app, "transcript".into(), |s| async move {
                perform(&s, None, false).await
            })
            .await?;
        }
        Rankings => {
            single(app, "rankings".into(), |s| async move {
                let _transcript = s.academics.transcript.lock().await;
                let scope = session_scope(&s)?;
                let (session, user) = session(&s).await?;
                let ranks = records::fetch_rankings(&session, &user).await;
                let _guard = commit_scope(&s, &scope).await?;
                let db = s.db.lock();
                require_same_account(&db, &user)?;
                if grades::save_rankings(&db, &user, &ranks)? {
                    if ranks["denied"] == true {
                        return Err(Error::new(403, "RANKINGS_DENIED", "教务暂未授权查询排名"));
                    }
                    return Err(Error::new(502, "RANKINGS_INCOMPLETE", "排名尚未更新"));
                }
                Ok(Value::Null)
            })
            .await?;
        }
        Timetable => {
            let _ = timetable_sync(State(app), Query(Term::default())).await?;
        }
        Exams => {
            let _ = exams_sync(State(app), Query(Term::default())).await?;
        }
        Plan => {
            let _ = plan::view(State(app), Input(json!({"refresh":true}))).await?;
        }
        Rooms => classrooms::refresh(&app).await?,
        Enrolled => enrollment::refresh_roster(&app).await?,
        _ => return Err(Error::internal()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn late_schedule_reply_cannot_overwrite_another_account() {
        let (_tmp, app) = crate::tests::fixture();
        app.db.set("username", "original").unwrap();
        require_same_account(&app.db.lock(), "original").unwrap();
        for user in ["other", ""] {
            app.db.set("username", user).unwrap();
            assert!(require_same_account(&app.db.lock(), "original").is_err());
        }
    }
    #[tokio::test]
    async fn concurrent_requests_share_one_task() {
        let (_dir, app) = crate::tests::fixture();
        let a = single(app.clone(), "one".into(), |_| async {
            tokio::task::yield_now().await;
            Ok(123.into())
        });
        let b = single(app.clone(), "one".into(), |_| async {
            Err(Error::internal())
        });
        let (a, b) = tokio::join!(biased;a,b);
        assert_eq!(a.unwrap(), 123);
        assert_eq!(b.unwrap(), 123);
        assert!(app.academics.pending.lock().is_empty());
    }
}

#[tokio::test]
async fn a_reply_from_an_old_login_cannot_commit_even_for_the_same_user() {
    let (_dir, app) = crate::tests::fixture();
    app.db.set("username", "alice").unwrap();
    for (key, value) in [
        ("login_revision", "new"),
        ("base_url", "https://another.invalid/"),
    ] {
        let before = session_scope(&app).unwrap();
        app.db.set(key, value).unwrap();
        assert!(commit_scope(&app, &before).await.is_err());
    }
    let before = session_scope(&app).unwrap();
    app.webvpn.account_changed();
    assert!(commit_scope(&app, &before).await.is_err());
}
