use crate::{
    App, Result, Value, db, digest, error::Input, grades::Course, json, transport::string,
};
use axum::{Json, extract::State};
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::{BTreeMap, BTreeSet};

fn baseline<T: serde::de::DeserializeOwned>(
    db: &Connection,
    owner: &str,
    stream: &str,
) -> Result<Option<T>> {
    let text: Option<String> = db
        .query_row(
            "SELECT snapshot FROM change_baselines WHERE owner=? AND stream=?",
            [owner, stream],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text.and_then(|s| serde_json::from_str(&s).ok()))
}
fn save(db: &Connection, owner: &str, stream: &str, data: &impl serde::Serialize) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO change_baselines(owner,stream,snapshot) VALUES(?,?,?)",
        params![owner, stream, serde_json::to_string(data)?],
    )?;
    Ok(())
}
fn queue(db: &Connection, owner: &str, stream: &str, target: &str, payload: Value) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO pending_changes(owner,stream,target,payload) VALUES(?,?,?,?)",
        params![owner, stream, target, payload.to_string()],
    )?;
    Ok(())
}

pub fn grades(db: &Connection, user: &str, list: &[Course]) -> Result<()> {
    let owner = digest(user);
    let mut scores: Option<BTreeMap<String, String>> = baseline(db, &owner, "grades")?;
    let established = scores.is_some();
    let scores = scores.get_or_insert_with(Default::default);
    // Keep previous results if the upstream temporarily leaves an older course out.
    for c in list.iter().filter(|c| c.source == "jwgl") {
        let Some(score) = c.score_numeric.map(|v| v.to_string()).or_else(|| {
            c.score_text.clone().filter(|s| {
                !matches!(
                    s.trim(),
                    "" | "-" | "--" | "未开放" | "未录入" | "待公布" | "暂无成绩"
                )
            })
        }) else {
            continue;
        };
        // Use the archive's identity. Two sections can share a course code while
        // carrying different credits, and should not correct each other on every sync.
        let key = digest(c.key());
        let value = digest(score);
        let old = scores.insert(key.clone(), value.clone());
        if established && old.as_ref() != Some(&value) {
            queue(
                db,
                &owner,
                "grades",
                &key,
                json!({"kind":if old.is_some(){"correction"}else{"grade"},
                "name":c.name,"term":c.term_code}),
            )?;
        }
    }
    save(db, &owner, "grades", scores)
}

pub fn exams(db: &Connection, user: &str, term: &str, items: &[Value]) -> Result<()> {
    let stream = format!("exam:{term}");
    let owner = digest(user);
    let mut map = BTreeMap::<String, Vec<String>>::new();
    let mut names = BTreeMap::new();
    for row in items {
        let name = string(&row["name"]);
        let key = match string(&row["courseCode"]) {
            k if !k.is_empty() => k,
            _ => name.clone(),
        };
        map.entry(key.clone())
            .or_default()
            .push(digest(row.to_string()));
        names.insert(key, name);
    }
    for rows in map.values_mut() {
        rows.sort()
    }
    if let Some((previous, old_names)) =
        baseline::<(BTreeMap<String, Vec<String>>, BTreeMap<String, String>)>(db, &owner, &stream)?
    {
        for key in map.keys().chain(previous.keys()).collect::<BTreeSet<_>>() {
            if map.get(key) != previous.get(key)
                && let Some(name) = names.get(key).or_else(|| old_names.get(key))
            {
                queue(
                    db,
                    &owner,
                    &stream,
                    key,
                    json!({"kind":"exam","name":name,"term":term,"removed":!map.contains_key(key)}),
                )?;
            }
        }
    }
    save(db, &owner, &stream, &(map, names))
}

pub fn materials<'a>(
    db: &Connection,
    library: &str,
    dir: &str,
    entries: impl Iterator<Item = (&'a String, &'a str)>,
) -> Result<()> {
    let stream = format!("files:{dir}");
    let previous = baseline::<BTreeSet<String>>(db, library, &stream)?;
    let established = previous.is_some();
    let mut seen = previous.unwrap_or_default();
    let (course, scope) = dir.split_once(':').unwrap_or((dir, "materials"));
    let mut name = None;
    for (key, title) in entries {
        if seen.insert(key.clone()) {
            name = Some(title)
        }
    }
    if established && let Some(name) = name {
        queue(
            db,
            library,
            &stream,
            course,
            json!({"kind":"material","name":name,"scope":scope,"courseId":course}),
        )?;
    }
    save(db, library, &stream, &seen)
}

fn claim(db: &mut Connection, library: Option<&str>) -> Result<Vec<Value>> {
    let tx = db.transaction()?;
    let academic = db::get(&tx, "username")?
        .filter(|s| !s.is_empty())
        .map(digest);
    let mut result = Vec::new();
    for owner in [academic.as_deref(), library].into_iter().flatten() {
        let mut stmt =
            tx.prepare("SELECT payload FROM pending_changes WHERE owner=? ORDER BY rowid")?;
        for row in stmt.query_map([owner], |row| row.get::<_, String>(0))? {
            result.push(serde_json::from_str(&row?)?);
        }
        if !result.is_empty() {
            tx.execute("DELETE FROM pending_changes WHERE owner=?", [owner])?;
        }
    }
    tx.commit()?;
    Ok(result)
}

pub async fn take(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    if body != json!({}) {
        return Err(crate::Error::invalid("提醒参数无效"));
    }
    if app.academics.syncing() || app.learning.scanning() {
        return Ok(Json(json!({"busy":true,"items":[]})));
    }
    let library = app.learning.active_library();
    let items = claim(&mut app.db.lock(), library.as_deref())?;
    Ok(Json(json!({"busy":false,"items":items})))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn course(n: i32, score: f64) -> Course {
        Course {
            id: n.to_string(),
            external_id: None,
            course_code: None,
            name: format!("课程{n}"),
            term_code: "2026-2027-1".into(),
            term_name: String::new(),
            score_numeric: Some(score),
            score_text: None,
            credits: 3.,
            category: None,
            inclusion_source: "rule".into(),
            inclusion_status: "included".into(),
            source: "jwgl".into(),
        }
    }
    #[test]
    fn same_code_different_credits_and_unpublished_marks_are_quiet() {
        let (_dir, app) = crate::tests::fixture();
        let mut db = app.db.lock();
        db::set(&db, "username", "account").unwrap();
        let mut a = course(1, 80.);
        let mut b = course(2, 90.);
        a.course_code = Some("same".into());
        b.course_code = a.course_code.clone();
        b.credits = 2.;
        let mut c = course(3, 0.);
        c.score_numeric = None;
        c.score_text = Some("未录入".into());
        grades(&db, "account", &[a.clone(), b.clone(), c]).unwrap();
        grades(&db, "account", &[b, a]).unwrap();
        assert!(claim(&mut db, None).unwrap().is_empty());
        grades(&db, "account", &[course(3, 0.)]).unwrap();
        let events = claim(&mut db, None).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "grade");
        assert!(events[0].get("courseId").is_none());
    }
    #[test]
    fn silent_first_success_then_claim_exactly_once_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite");
        let term = "2026-2027-1";
        let k = String::from("1");
        {
            let db = db::Db::open(&path).unwrap();
            db.set("username", "account").unwrap();
            let mut db = db.lock();
            grades(&db, "account", &[course(1, 90.)]).unwrap();
            exams(
                &db,
                "account",
                term,
                &[json!({"name":"课程3","time":"上午"})],
            )
            .unwrap();
            materials(&db, "library", "c", [(&k, "课程4")].into_iter()).unwrap();
            assert!(claim(&mut db, Some("library")).unwrap().is_empty());
            let tx = db.transaction().unwrap();
            grades(&tx, "account", &[course(9, 81.)]).unwrap();
            tx.rollback().unwrap();
            grades(&db, "account", &[course(1, 91.), course(2, 92.)]).unwrap();
            exams(
                &db,
                "account",
                term,
                &[json!({"name":"课程3","time":"下午"})],
            )
            .unwrap();
            materials(
                &db,
                "library",
                "c",
                [(&k, "课程4"), (&"2".to_string(), "课程4")].into_iter(),
            )
            .unwrap();
        }
        let db = db::Db::open(&path).unwrap();
        let mut db = db.lock();
        grades(&db, "account", &[course(2, 92.)]).unwrap();
        grades(&db, "account", &[course(1, 91.), course(2, 92.)]).unwrap();
        let v = claim(&mut db, Some("other")).unwrap();
        assert_eq!(v.len(), 3);
        assert_eq!(v[0]["kind"], "correction");
        assert_eq!(v[1]["kind"], "grade");
        assert_eq!(v[2]["kind"], "exam");
        assert!(!json!(v).to_string().contains("91"));
        assert_eq!(claim(&mut db, Some("library")).unwrap().len(), 1);
        assert!(claim(&mut db, Some("library")).unwrap().is_empty());
    }
}
