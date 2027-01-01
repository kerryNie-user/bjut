use crate::{Error, Result, Value, db, digest, json, now};
use bjut_sdk::jwglxt::timetable::Schedule;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::{HashMap, HashSet};
pub(super) fn latest(db: &Connection) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT code FROM timetable_terms ORDER BY code DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?)
}
pub(super) fn save(db: &mut Connection, mut batch: Vec<Schedule>) -> Result<Value> {
    let tx = db.transaction()?;
    let mut count = 0;
    for data in &mut batch {
        let t = &mut data.term;
        if t.start_date.is_none() {
            t.start_date = tx
                .query_row(
                    "SELECT start_date FROM timetable_terms WHERE code=?",
                    [&t.code],
                    |r| r.get(0),
                )
                .optional()?
                .flatten()
        }
        let stamp = now();
        tx.execute("INSERT INTO timetable_terms VALUES(?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET start_date=excluded.start_date,max_week=excluded.max_week,checked_at=excluded.checked_at",params![t.code,t.year,t.semester,t.start_date,t.max_week,stamp])?;
        let owner = digest(db::get(&tx, "username")?.unwrap_or_default());
        tx.execute(
            "INSERT OR REPLACE INTO reminder_term_owners(term,owner) VALUES (?,?)",
            params![t.code, owner],
        )?;
        count += data.lessons.len();
        data.lessons.sort_by(|a, b| a.key.cmp(&b.key));
        data.periods
            .sort_by(|a, b| (&a.campus_id, a.period).cmp(&(&b.campus_id, b.period)));
        let prev=tx.query_row("SELECT id,fingerprint FROM timetable_revisions WHERE term_code=? ORDER BY id DESC LIMIT 1",[&t.code],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).optional()?;
        let fingerprint = digest(serde_json::to_vec(data)?);
        if prev.as_ref().is_some_and(|p| p.1 == fingerprint) {
            continue;
        }
        let old = tx
            .prepare("SELECT key FROM timetable_lessons WHERE revision_id=?")?
            .query_map([prev.map(|p| p.0)], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        let added = data
            .lessons
            .iter()
            .filter(|l| !old.contains(&l.key))
            .count();
        let removed = old.len() + added - data.lessons.len();
        let t = &data.term;
        tx.execute("INSERT INTO timetable_revisions(term_code,observed_at,fingerprint,start_date,max_week,lesson_count,added,removed) VALUES(?,?,?,?,?,?,?,?)",params![t.code,stamp,fingerprint,t.start_date,t.max_week,data.lessons.len(),added,removed])?;
        let id = tx.last_insert_rowid();
        for l in &data.lessons {
            tx.prepare_cached("INSERT INTO timetable_lessons VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")?
                .execute(params![
                    id,
                    l.key,
                    l.name,
                    l.course_code,
                    l.teacher,
                    l.location,
                    l.campus_id,
                    l.campus,
                    l.day,
                    l.start_period,
                    l.end_period,
                    l.week_text,
                    l.note
                ])?;
            for w in &l.weeks {
                tx.prepare_cached("INSERT INTO timetable_weeks VALUES(?,?,?)")?
                    .execute(params![id, l.key, w])?;
            }
        }
        for p in &data.periods {
            tx.prepare_cached("INSERT INTO timetable_periods VALUES(?,?,?,?,?)")?
                .execute(params![id, p.campus_id, p.period, p.start_time, p.end_time])?;
        }
    }
    if let Some(first) = batch.first() {
        tx.execute("INSERT INTO settings(key,value) VALUES('timetable_current_term',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE excluded.value>settings.value",[&first.term.code])?;
    }
    tx.commit()?;
    Ok(json!({"termCount":batch.len(),"lessonCount":count}))
}
pub(super) fn view(db: &Connection, term: Option<&str>) -> Result<Value> {
    let terms = db::rows(
        db,
        "SELECT code,year,semester,start_date AS startDate,max_week AS maxWeek,checked_at AS checkedAt FROM timetable_terms ORDER BY year DESC,semester DESC",
        [],
    )?;
    let current = db::get(db, "timetable_current_term")?;
    let selected = term
        .or(current.as_deref())
        .or_else(|| terms.first()?.get("code")?.as_str())
        .unwrap_or_default();
    let revisions = db::rows(
        db,
        "SELECT id,term_code AS termCode,observed_at AS observedAt,lesson_count AS lessonCount,added,removed FROM timetable_revisions WHERE term_code=? ORDER BY id DESC",
        [selected],
    )?;
    let mut snapshot = Value::Null;
    if let (Some(t), Some(r)) = (
        terms.iter().find(|t| t["code"] == selected),
        revisions.first(),
    ) {
        let id = r["id"].as_i64().ok_or_else(Error::internal)?;
        let mut t = t.clone();
        t.as_object_mut().unwrap().remove("checkedAt");
        let (date, max): (Option<String>, usize) = db.query_row(
            "SELECT start_date,max_week FROM timetable_revisions WHERE id=?",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        t["startDate"] = json!(date);
        t["maxWeek"] = json!(max);
        let mut lessons = db::rows(
            db,
            "SELECT key,name,course_code AS courseCode,teacher,location,campus_id AS campusId,campus,day,start_period AS startPeriod,end_period AS endPeriod,week_text AS weekText,note FROM timetable_lessons WHERE revision_id=? ORDER BY day,start_period,name",
            [id],
        )?;
        let mut weeks = HashMap::<String, Vec<usize>>::new();
        let mut st = db.prepare(
            "SELECT lesson_key,week FROM timetable_weeks WHERE revision_id=? ORDER BY week",
        )?;
        let mut rows = st.query([id])?;
        while let Some(row) = rows.next()? {
            weeks.entry(row.get(0)?).or_default().push(row.get(1)?)
        }
        for l in &mut lessons {
            l["weeks"] = json!(
                weeks
                    .remove(l["key"].as_str().unwrap_or_default())
                    .unwrap_or_default()
            )
        }
        let periods = db::rows(
            db,
            "SELECT campus_id AS campusId,period,start_time AS startTime,end_time AS endTime FROM timetable_periods WHERE revision_id=? ORDER BY campus_id,period",
            [id],
        )?;
        snapshot = json!({"term":t,"revision":r,"lessons":lessons,"periods":periods});
    }
    Ok(json!({"terms":terms,"currentTerm":current,"snapshot":snapshot,"revisions":revisions}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use bjut_sdk::jwglxt::timetable::{Calendar, Period, lessons};
    fn schedule(room: &str) -> Schedule {
        let row = json!({"kcmc":"示例","kch":"X","xqj":"3","jcs":"3-4","zcd":"1-8周(双)","cdmc":room,"xqh_id":"1"});
        let list=lessons(&json!({"kbList":[row,row],"jfckbkg":true,"xnxqsfkz":"false","xkkg":true,"sjkList":[{"kcmc":"课程设计","qsjsz":"14-16周"}]})).unwrap();
        Schedule {
            term: Calendar {
                code: "2026-2027-2".into(),
                year: 2026,
                semester: 2,
                start_date: None,
                max_week: 16,
            },
            lessons: list,
            periods: Vec::new(),
        }
    }
    #[test]
    fn spring_schedule_without_start_date_survives_refresh() {
        let (_root, app) = crate::tests::fixture();
        let mut db = app.db.lock();
        let result = save(&mut db, vec![schedule("A")]).unwrap();
        assert_eq!(result["lessonCount"], 2);
        save(&mut db, vec![schedule("A")]).unwrap();
        let view1 = view(&db, None).unwrap();
        assert_eq!(view1["currentTerm"], "2026-2027-2");
        assert_eq!(view1["revisions"].as_array().unwrap().len(), 1);
        assert_eq!(
            view1["snapshot"]["lessons"][1]["weeks"],
            json!([2, 4, 6, 8])
        );
        save(&mut db, vec![schedule("B")]).unwrap();
        let v = view(&db, Some("2026-2027-2")).unwrap();
        assert_eq!(v["revisions"][0]["added"], 1);
        assert_eq!(v["revisions"][0]["removed"], 1);
        assert_eq!(v["revisions"].as_array().unwrap().len(), 2);
    }
    #[test]
    fn malformed_schedule_does_not_replace_snapshot() {
        let (_root, app) = crate::tests::fixture();
        let mut db = app.db.lock();
        save(&mut db, vec![schedule("A")]).unwrap();
        let old = view(&db, None).unwrap();
        assert!(lessons(&json!({"kbList":[],"jfckbkg":true,"xkkg":false})).is_err());
        assert!(lessons(&json!({"kbList":[{"kcmc":"课"}],"jfckbkg":true,"xkkg":true})).is_err());
        let mut broken = schedule("B");
        broken.periods = (0..2)
            .map(|_| Period {
                campus_id: "A".into(),
                period: 3,
                start_time: "09:55".into(),
                end_time: "10:40".into(),
            })
            .collect();
        assert!(save(&mut db, vec![broken]).is_err());
        assert_eq!(view(&db, None).unwrap(), old);
    }
}
