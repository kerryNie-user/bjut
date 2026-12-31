use crate::{
    App, Error, Result, Value,
    db::{self, Db},
    digest,
    error::Input,
    json,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    pub id: String,
    pub external_id: Option<String>,
    pub course_code: Option<String>,
    pub name: String,
    pub term_code: String,
    pub term_name: String,
    pub score_numeric: Option<f64>,
    pub score_text: Option<String>,
    pub credits: f64,
    pub category: Option<String>,
    pub inclusion_status: String,
    pub inclusion_source: String,
    pub source: String,
}
pub fn rule(category: Option<&str>) -> &'static str {
    match category.unwrap_or("") {
        "公共基础必修课" | "学科基础必修课" | "实践环节必修课" | "专业选修课" => {
            "included"
        }
        "通识教育选修课" | "校选修课" | "自主课程" => "excluded",
        _ => "pending",
    }
}
impl Course {
    pub(crate) fn key(&self) -> String {
        let code = self.course_code.clone().unwrap_or_else(|| {
            self.name
                .split_whitespace()
                .collect::<String>()
                .to_lowercase()
        });
        format!("{}|{}|{:.4}", self.term_code, code, self.credits)
    }
    fn pass(&self) -> bool {
        self.score_text
            .as_deref()
            .is_some_and(|s| s.trim() == "通过")
    }
    fn included(&self) -> bool {
        self.inclusion_status == "included"
    }
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/dashboard", get(dashboard))
        .route("/api/courses", get(courses))
        .route("/api/courses/{id}/inclusion", patch(inclusion))
        .route("/api/grade-trial", get(trial).put(save_trial))
        .route("/api/sync-runs", get(sync_runs))
}
pub fn list(db: &Connection) -> Result<Vec<Course>> {
    let mut stmt=db.prepare_cached("SELECT id,external_id,course_code,name,term_code,term_name,score_numeric,score_text,credits,category,inclusion_status,inclusion_source,source FROM courses ORDER BY term_code,name,id")?;
    let courses = stmt
        .query_map([], |r| {
            Ok(Course {
                id: r.get(0)?,
                external_id: r.get(1)?,
                course_code: r.get(2)?,
                name: r.get(3)?,
                term_code: r.get(4)?,
                term_name: r.get(5)?,
                score_numeric: r.get(6)?,
                score_text: r.get(7)?,
                credits: r.get(8)?,
                category: r.get(9)?,
                inclusion_status: r.get(10)?,
                inclusion_source: r.get(11)?,
                source: r.get(12)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(courses)
}
pub fn normalize(db: &Db) -> Result<()> {
    let mut db = db.lock();
    let tx = db.transaction()?;
    for c in list(&tx)?.into_iter().filter(|v| v.source == "jwgl") {
        let status = rule(c.category.as_deref());
        if (status == "pending" && c.inclusion_source == "manual")
            || (status == c.inclusion_status && c.inclusion_source == "rule")
        {
            continue;
        }
        tx.execute("UPDATE courses SET inclusion_status=?,inclusion_source='rule',updated_at=CURRENT_TIMESTAMP WHERE id=?",params![status,c.id])?;
    }
    tx.commit()?;
    Ok(())
}
fn summary(courses: &[Course]) -> Value {
    let (mut credits, mut points, mut pending, mut completed) = (0., 0., 0, 0);
    for c in courses {
        if c.inclusion_status == "pending" {
            pending += 1
        }
        if let Some(n) = c.score_numeric {
            completed += 1;
            if !c.pass() {
                credits += c.credits;
                points += n * c.credits;
            }
        }
    }
    let average = if credits > 0.0 {
        Some(points / credits)
    } else {
        None
    };
    json!({"weightedAverage":average,"includedCredits":credits,"weightedPoints":points,
        "pendingCount":pending,"completedCourseCount":completed,"totalCourseCount":courses.len()})
}
fn visible(db: &Connection) -> Result<(bool, Vec<Course>)> {
    let only = db::get(db, "weighted_only")?.as_deref() == Some("1");
    let mut courses = list(db)?;
    if only {
        courses.retain(|c| c.included() && c.score_numeric.is_some())
    }
    Ok((only, courses))
}
async fn courses(State(s): State<App>) -> Result<Json<Vec<Course>>> {
    Ok(Json(visible(&s.db.lock())?.1))
}
fn rankings(db: &Connection, name: &str) -> Result<Value> {
    if name.is_empty() {
        return Ok(Value::Null);
    }
    let saved = db::get(db, &format!("grade_rankings:{}", digest(name)))?
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    Ok(saved
        .filter(|v| {
            ["preview", "result"].iter().all(|k| {
                v[k]["stale"].is_boolean()
                    && v[k]["rows"]
                        .as_array()
                        .is_some_and(|a| a.iter().all(crate::academic::valid_rank))
            })
        })
        .unwrap_or_default())
}
async fn dashboard(State(s): State<App>) -> Result<Json<Value>> {
    let db = s.db.lock();
    let (only, courses) = visible(&db)?;
    let mut result = summary(&courses);
    result["weightedOnly"] = only.into();
    let semesters = courses
        .chunk_by(|a, b| a.term_code == b.term_code)
        .map(|group| {
            let mut v = summary(group);
            v["termCode"] = json!(group[0].term_code);
            v["termName"] = json!(group[0].term_name);
            v
        })
        .collect::<Vec<_>>();
    result["semesters"] = semesters.into();
    result["recentCourses"] = json!(
        courses
            .iter()
            .rev()
            .filter(|v| v.score_numeric.is_some())
            .take(5)
            .collect::<Vec<_>>()
    );
    result["rankings"] = rankings(&db, &db::get(&db, "username")?.unwrap_or_default())?;
    Ok(Json(result))
}
async fn inclusion(
    State(s): State<App>,
    Path(id): Path<String>,
    Input(v): Input,
) -> Result<StatusCode> {
    let status = v["inclusionStatus"].as_str().unwrap_or_default();
    if !matches!(status, "included" | "excluded" | "pending") {
        return Err(Error::invalid("请求无效"));
    }
    let db = s.db.lock();
    let category: Option<String> = db
        .query_row("SELECT category FROM courses WHERE id=?", [&id], |r| {
            r.get(0)
        })
        .optional()?
        .ok_or_else(|| Error::conflict("找不到课程"))?;
    if rule(category.as_deref()) != "pending" {
        return Err(Error::new(400, "INVALID_COURSE", "计入状态由课程类别固定"));
    }
    db.execute("UPDATE courses SET inclusion_status=?,inclusion_source='manual',updated_at=CURRENT_TIMESTAMP WHERE id=?",[status,&id])?;
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    id: String,
    name: String,
    term_code: String,
    credits: f64,
}
#[derive(Serialize, Deserialize, Default)]
struct Draft {
    plans: Vec<Plan>,
    scores: BTreeMap<String, Option<f64>>,
}
fn draft(v: Value) -> Result<Draft> {
    let invalid = || Error::invalid("请检查测试成绩或刷新页面");
    let mut d: Draft = serde_json::from_value(v).map_err(|_| invalid())?;
    if d.plans.len() > 500
        || d.scores.iter().any(|(k, v)| {
            k.encode_utf16().count() > 256 || v.is_some_and(|x| !(0.0..=100.0).contains(&x))
        })
    {
        return Err(invalid());
    }
    for plan in &mut d.plans {
        plan.name = plan.name.trim().into();
        if !re!(r"^plan-[a-zA-Z0-9_-]+$").is_match(&plan.id)
            || !(1..=120).contains(&plan.name.encode_utf16().count())
            || !(1..=50).contains(&plan.term_code.encode_utf16().count())
            || !(plan.credits > 0.0 && plan.credits <= 100.0)
        {
            return Err(invalid());
        }
    }
    Ok(d)
}
async fn trial(State(s): State<App>) -> Result<Json<Value>> {
    let db = s.db.lock();
    let owner = digest(db::get(&db, "username")?.unwrap_or_default());
    let only = db::get(&db, "weighted_only")?.as_deref() == Some("1");
    let courses = list(&db)?
        .into_iter()
        .filter(|c| !c.pass() && (!only || c.included()))
        .collect::<Vec<_>>();
    let saved = match db::get(&db, &format!("grade_trial:{owner}"))? {
        Some(raw) => draft(serde_json::from_str(&raw)?)?,
        None => Draft::default(),
    };
    Ok(Json(json!({"owner":owner,"courses":courses,"draft":saved})))
}
async fn save_trial(State(s): State<App>, Input(mut v): Input) -> Result<StatusCode> {
    let db = s.db.lock();
    let owner = digest(db::get(&db, "username")?.unwrap_or_default());
    if v["owner"] != owner {
        return Err(Error::invalid("请检查测试成绩或刷新页面"));
    }
    let d = draft(v["draft"].take())?;
    db::set(
        &db,
        &format!("grade_trial:{owner}"),
        &serde_json::to_string(&d)?,
    )?;
    Ok(StatusCode::NO_CONTENT)
}
pub fn runs(db: &Connection) -> Result<Vec<Value>> {
    db::rows(
        db,
        "SELECT id,started_at AS startedAt,finished_at AS finishedAt,status,fetched_count AS fetchedCount,inserted_count AS insertedCount,updated_count AS updatedCount,error_code AS errorCode,error_message AS errorMessage FROM sync_runs ORDER BY id DESC LIMIT 100",
        [],
    )
}
async fn sync_runs(State(s): State<App>) -> Result<Json<Vec<Value>>> {
    Ok(Json(runs(&s.db.lock())?))
}

// A ranking-only retry writes one cache entry and never reimports the transcript.
pub fn save_rankings(db: &Connection, username: &str, updates: &Value) -> Result<bool> {
    let mut history = rankings(db, username)?;
    let mut incomplete = false;
    for kind in ["preview", "result"] {
        let cached = history[kind]["rows"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let stale = updates[kind]
            .as_array()
            .is_none_or(|a| a.is_empty() && !cached.is_empty());
        let items = if stale {
            Value::Array(cached)
        } else {
            updates[kind].clone()
        };
        history[kind] = json!({"rows":items,"stale":stale});
        incomplete |= stale;
    }
    db::set(
        db,
        &format!("grade_rankings:{}", digest(username)),
        &history.to_string(),
    )?;
    Ok(incomplete)
}

// Manual sync commits the transcript, ranking cache and run state together.
pub fn replace(
    db: &mut Connection,
    id: i64,
    username: &str,
    mut courses: Vec<Course>,
    updates: Option<Value>,
) -> Result<Value> {
    let tx = db.transaction()?;
    let prior = list(&tx)?
        .into_iter()
        .filter(|c| c.source == "jwgl")
        .filter_map(|c| c.external_id.clone().map(|k| (k, c)))
        .collect::<HashMap<_, _>>();
    let mut ids = HashSet::new();
    let mut keys = HashSet::new();
    let mut updated = 0;
    for c in &mut courses {
        let external = c
            .external_id
            .as_ref()
            .ok_or_else(|| Error::conflict("正式成绩缺少教务 ID"))?;
        if c.source != "jwgl" || !ids.insert(external.clone()) || !keys.insert(c.key()) {
            return Err(Error::conflict("教务返回了重复的正式成绩"));
        }
        if let Some(prev) = prior.get(external) {
            updated += 1;
            if rule(c.category.as_deref()) == "pending" && prev.inclusion_source == "manual" {
                c.inclusion_source = "manual".into();
                c.inclusion_status = prev.inclusion_status.clone()
            }
        }
    }
    tx.execute("DELETE FROM courses WHERE source='jwgl'", [])?;
    for c in &courses {
        let key = c.key();
        tx.execute("DELETE FROM courses WHERE dedupe_key=?", [&key])?;
        tx.execute("INSERT INTO courses(id,external_id,dedupe_key,course_code,name,term_code,term_name,score_numeric,score_text,credits,category,inclusion_status,inclusion_source,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            params![c.id,c.external_id,key,c.course_code,c.name,c.term_code,c.term_name,c.score_numeric,c.score_text,c.credits,c.category,c.inclusion_status,c.inclusion_source,c.source])?;
    }
    let incomplete = match updates.as_ref() {
        Some(data) => save_rankings(&tx, username, data)?,
        None => false,
    };
    crate::changes::grades(&tx, username, &courses)?;
    db::set(&tx, "username", username)?;
    tx.execute("UPDATE sync_runs SET finished_at=CURRENT_TIMESTAMP,status='succeeded',fetched_count=?,inserted_count=?,updated_count=? WHERE id=?",params![courses.len(),courses.len()-updated,updated,id])?;
    let mut result = runs(&tx)?
        .into_iter()
        .find(|r| r["id"] == id)
        .ok_or_else(Error::internal)?;
    result["rankingsIncomplete"] = incomplete.into();
    if updates.as_ref().is_some_and(|data| data["denied"] == true) {
        result["rankingsDenied"] = true.into();
    }
    tx.commit()?;
    Ok(result)
}
