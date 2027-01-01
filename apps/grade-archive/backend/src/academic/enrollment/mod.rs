mod progress;
#[cfg(test)]
mod tests;

use crate::{App, Error, Result, Value, digest, error::Input, now};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use bjut_sdk::jwglxt::enrollment::{Access, Filter, Index, Roster, Section, Timetable};
#[cfg(test)]
use bjut_sdk::jwglxt::enrollment::{Category, meetings};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};
use uuid::Uuid;

#[derive(Default)]
struct Reader {
    scope: String,
    handle: Option<Access>,
}

impl Reader {
    fn clear(&mut self) {
        self.handle = None;
    }
    fn access(&mut self) -> Result<&mut Access> {
        self.handle.as_mut().ok_or_else(Error::missing)
    }
    async fn index(&mut self, app: &App, owner: &str) -> Result<Option<Index>> {
        let base = app.db.base()?;
        if base.trim_end_matches('/') != crate::transport::campus::SCHOOL {
            return Err(Error::invalid("自主选课仅支持北京工业大学本科教学管理系统"));
        }
        let rev = super::connection_scope(app)?;
        if self.scope != rev
            || self
                .handle
                .as_ref()
                .is_some_and(|a| a.owner() != owner || a.idle().as_secs() >= 900)
        {
            self.clear();
        }
        if let Some(access) = self.handle.as_mut() {
            match access.index().await {
                Err(e) if e.code == "JWGL_SESSION_EXPIRED" => self.clear(),
                result => return Ok(result?),
            }
        }
        super::require_same_account(&app.db.lock(), owner)?;
        let password = crate::platform::read(owner).await?;
        let mut access = super::login::open(app, &base, owner, &password)
            .await?
            .enrollment()?;
        let index = access.index().await?;
        if super::connection_scope(app)? != rev {
            return Err(crate::transport::campus::changed().into());
        }
        self.scope = rev;
        self.handle = Some(access);
        Ok(index)
    }
}

#[derive(Default)]
pub(super) struct Service {
    access: Arc<AsyncMutex<Reader>>,
    progress: progress::Progress,
    reset: AtomicBool,
}
impl Service {
    pub fn busy(&self) -> bool {
        self.access.try_lock().is_err()
    }
    pub fn invalidate(&self) {
        self.reset.store(true, Ordering::Release);
        self.progress.clear();
        if let Ok(mut access) = self.access.try_lock() {
            access.clear();
        }
    }
    fn acquire(&self) -> Result<OwnedMutexGuard<Reader>> {
        let mut lock = self
            .access
            .clone()
            .try_lock_owned()
            .map_err(|_| Error::conflict("已有查询正在进行，请稍后再试"))?;
        if self.reset.swap(false, Ordering::AcqRel) {
            lock.clear();
        }
        Ok(lock)
    }
}

#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    revision: String,
    term: String,
    checked_at: Option<String>,
    notice: String,
    search: Option<Search>,
    timetable: Option<Timetable>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    filter: Filter,
    checked_at: String,
    rows: Vec<Section>,
    more: bool,
    next: Option<usize>,
    unscheduled: usize,
}

fn read(db: &Connection, owner: &str, term: Option<&str>) -> Result<Snapshot> {
    let raw: Option<String> = db
        .query_row(
            "SELECT snapshot FROM enrollment_queries
             WHERE owner=?1 AND (?2 IS NULL OR term=?2) ORDER BY rowid DESC LIMIT 1",
            params![digest(owner), term],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match raw {
        Some(raw) => serde_json::from_str(&raw)?,
        None => Snapshot {
            term: term.unwrap_or_default().into(),
            ..Default::default()
        },
    })
}
fn user(app: &App) -> Result<String> {
    let name = app.db.username()?;
    if name.is_empty() {
        return Err(Error::missing());
    }
    Ok(name)
}
impl Snapshot {
    fn record_roster(&mut self, app: &App, owner: &str, roster: &Roster) -> Result<()> {
        let db = app.db.lock();
        super::require_same_account(&db, owner)?;
        let weeks = db
            .query_row(
                "SELECT t.max_week FROM timetable_terms t
             JOIN reminder_term_owners o ON o.term=t.code
             WHERE t.code=? AND o.owner=?",
                params![self.term, digest(owner)],
                |row| row.get::<_, usize>(0),
            )
            .optional()?;
        drop(db);
        self.timetable = Some(roster.timetable(weeks));
        if let Some(search) = &mut self.search {
            search.unscheduled = roster.unscheduled();
            for row in &mut search.rows {
                row.compare(roster);
            }
        }
        Ok(())
    }

    fn current(app: &App, owner: &str) -> Result<Self> {
        let db = app.db.lock();
        super::require_same_account(&db, owner)?;
        read(&db, owner, None)
    }

    fn save(&self, app: &App, owner: &str) -> Result<()> {
        let db = app.db.lock();
        super::require_same_account(&db, owner)?;
        db.execute(
            "INSERT OR REPLACE INTO enrollment_queries(owner,term,snapshot) VALUES(?,?,?)",
            params![digest(owner), self.term, serde_json::to_string(self)?],
        )?;
        Ok(())
    }

    fn check(&self, rev: &str) -> Result<()> {
        if self.revision.is_empty() || self.revision != rev {
            return Err(Error::conflict("查询结果已更新，请刷新后再操作"));
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revision {
    revision: String,
}

fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| Error::invalid("选课参数无效"))
}

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/api/enrollment", get(view))
        .route("/api/enrollment/events", get(progress::events))
        .route("/api/enrollment/search", post(search))
        .route("/api/enrollment/more", post(more))
        .route("/api/enrollment/timetable", post(timetable))
}

async fn view(State(app): State<App>) -> Result<Json<Value>> {
    // A browser may have disconnected while an earlier catalog request is
    // still running. Expose only this account's in-flight read, never persist it.
    let owner = user(&app)?;
    let prefix = super::pending_key(&app, &format!("enroll:{}:", digest(&owner)))?;
    let reading = app
        .academics
        .pending
        .lock()
        .keys()
        .any(|k| k.starts_with(&prefix));
    let mut state = serde_json::to_value(Snapshot::current(&app, &owner)?)?;
    if reading {
        state["reading"] = Value::Bool(true);
        if let Some(loading) = app.academics.enrollment.progress.loading(&owner) {
            state["loading"] = loading;
        }
    }
    Ok(Json(state))
}

#[derive(Serialize)]
enum Read {
    Search(Filter),
    More(String),
    Timetable,
}

async fn search(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    load(app, Read::Search(parse::<Filter>(body)?.validate()?))
        .await
        .map(Json)
}
async fn more(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    load(app, Read::More(parse::<Revision>(body)?.revision))
        .await
        .map(Json)
}
async fn timetable(State(app): State<App>) -> Result<Json<Value>> {
    load(app, Read::Timetable).await.map(Json)
}

// Scheduled refresh reads the roster without replacing the current search.
pub(super) async fn refresh_roster(app: &App) -> Result<()> {
    let owner = user(app)?;
    let scope = super::connection_scope(app)?;
    let mut access = app.academics.enrollment.acquire()?;
    let Some(idx) = access.index(app, &owner).await? else {
        return Ok(());
    };
    let mut snapshot = read(&app.db.lock(), &owner, Some(&idx.term))?;
    let Some(category) = idx.category(snapshot.search.as_ref().map(|r| r.filter.category)) else {
        return Ok(());
    };
    let Some(tab) = access
        .access()?
        .tab(&idx, category)
        .await?
        .filter(|t| t.readable())
    else {
        return Ok(());
    };
    let roster = access.access()?.roster(&tab).await?;
    snapshot.record_roster(app, &owner, &roster)?;
    snapshot.notice.clear();
    snapshot.checked_at = Some(now());
    snapshot.revision = Uuid::new_v4().to_string();
    let _lock = super::commit_scope(app, &scope).await?;
    snapshot.save(app, &owner)
}

async fn load(app: App, request: Read) -> Result<Value> {
    let owner = user(&app)?;
    // A reconnect joins the same read. A closed tab cannot orphan the result
    // or allow another reader to append the very same batch twice.
    let key = format!(
        "enroll:{}:{}",
        digest(&owner),
        digest(serde_json::to_vec(&request)?)
    );
    super::single(app, key, move |app| async move {
        let scope = super::connection_scope(&app)?;
        let mut access = app.academics.enrollment.acquire()?;
        let mut snapshot = Snapshot::current(&app, &owner)?;
        let append = matches!(request, Read::More(_));
        let query = match request {
            Read::Search(filter) => Some((filter, 1)),
            Read::More(revision) => {
                snapshot.check(&revision)?;
                let last = snapshot
                    .search
                    .as_ref()
                    .filter(|s| s.more)
                    .ok_or_else(|| Error::invalid("已加载全部教学班"))?;
                Some((last.filter.clone(), last.next.ok_or_else(Error::parse)?))
            }
            Read::Timetable => None,
        };
        let progress = progress::Activity::new(&app, &owner);
        progress.loading("连接教务", 0, 0);
        let index = access.index(&app, &owner).await?;
        if let Some(idx) = &index
            && snapshot.term != idx.term
        {
            if append {
                return Err(Error::conflict("教务已切换学期，请重新查询"));
            }
            snapshot = read(&app.db.lock(), &owner, Some(&idx.term))?;
        }
        let tab = if let Some(idx) = index {
            let category = match &query {
                Some((filter, _)) => filter.category,
                None => idx
                    .category(snapshot.search.as_ref().map(|r| r.filter.category))
                    .ok_or_else(Error::parse)?,
            };
            progress.loading("检查开放状态", 0, 0);
            access.access()?.tab(&idx, category).await?
        } else {
            None
        };
        if let Some(tab) = tab.filter(|t| t.readable()) {
            progress.loading("读取已选课表", 0, 0);
            let roster = access.access()?.roster(&tab).await?;
            snapshot.record_roster(&app, &owner, &roster)?;
            if let Some((filter, start)) = query {
                progress.loading("查询课程", 0, 0);
                let (batch, next) = access
                    .access()?
                    .list(&tab, &filter, &roster, start, |done, total| {
                        progress.loading(
                            if append {
                                "追加教学班"
                            } else {
                                "加载教学班"
                            },
                            done,
                            total,
                        );
                    })
                    .await?;
                let mut rows = if append {
                    snapshot.search.take().ok_or_else(Error::parse)?.rows
                } else {
                    vec![]
                };
                let mut positions = rows
                    .iter()
                    .enumerate()
                    .map(|(i, r)| (r.id.clone(), i))
                    .collect::<std::collections::HashMap<_, _>>();
                for row in batch {
                    if let Some(&i) = positions.get(&row.id) {
                        rows[i] = row;
                    } else {
                        positions.insert(row.id.clone(), rows.len());
                        rows.push(row);
                    }
                }
                snapshot.search = Some(Search {
                    filter,
                    checked_at: now(),
                    rows,
                    more: next.is_some(),
                    next,
                    unscheduled: roster.unscheduled(),
                });
            }
            snapshot.notice.clear();
        } else {
            snapshot.notice = "暂未开放".into();
        }
        snapshot.checked_at = Some(now());
        snapshot.revision = Uuid::new_v4().to_string();
        let _lock = super::commit_scope(&app, &scope).await?;
        snapshot.save(&app, &owner)?;
        Ok(serde_json::to_value(snapshot)?)
    })
    .await
}
