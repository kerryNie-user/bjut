use super::{Session, split, term, valid_term};
use crate::{
    Error, Result, Value, db, digest, json, now,
    transport::{attr, number, selector, string, text},
};
use rusqlite::{Connection, OptionalExtension, params};
use scraper::Html;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};

fn unopened() -> Error {
    Error::new(
        409,
        "TIMETABLE_NOT_OPEN",
        "本次未获取到该学期课表，请稍后重试。",
    )
}
pub(super) fn weeks(raw: &str) -> Result<Vec<usize>> {
    let normalized = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '周')
        .collect::<String>()
        .replace('（', "(")
        .replace('）', ")");
    let mut set = BTreeSet::new();
    for part in normalized.split([',', '，', '、', ';']) {
        let m = re!(r"^第?([0-9]+)(?:-([0-9]+))?(?:\(([单双])\))?$")
            .captures(part)
            .ok_or_else(Error::parse)?;
        let start = m[1].parse::<usize>().map_err(|_| Error::parse())?;
        let end = m
            .get(2)
            .map(|v| v.as_str().parse::<usize>())
            .transpose()
            .map_err(|_| Error::parse())?
            .unwrap_or(start);
        if start < 1 || end > 60 || start > end {
            return Err(Error::parse());
        }
        for w in start..=end {
            if m.get(3)
                .is_none_or(|v| (v.as_str() == "单") == !w.is_multiple_of(2))
            {
                set.insert(w);
            }
        }
    }
    if set.is_empty() {
        return Err(Error::parse());
    }
    Ok(set.into_iter().collect())
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Lesson {
    #[serde(skip_serializing_if = "String::is_empty")]
    key: String,
    name: String,
    course_code: String,
    teacher: String,
    location: String,
    campus_id: String,
    campus: String,
    day: Option<usize>,
    start_period: Option<usize>,
    end_period: Option<usize>,
    weeks: Vec<usize>,
    week_text: String,
    note: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Period {
    campus_id: String,
    period: usize,
    start_time: String,
    end_time: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Calendar {
    code: String,
    year: usize,
    semester: usize,
    start_date: Option<String>,
    max_week: usize,
}
#[derive(Serialize)]
pub(super) struct Schedule {
    term: Calendar,
    lessons: Vec<Lesson>,
    periods: Vec<Period>,
}

fn lessons(v: &Value) -> Result<Vec<Lesson>> {
    if !v["kbList"].is_array()
        || v["jfckbkg"] != true
        || v["xnxqsfkz"] == "true"
        || !v["xkkg"].is_boolean()
    {
        return Err(Error::parse());
    }
    if v["xkkg"] == false {
        return Err(unopened());
    }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for key in ["kbList", "sjkList", "jxhjkcList"] {
        let Some(data) = v.get(key) else { continue };
        for row in data.as_array().ok_or_else(Error::parse)? {
            let field = |keys: &[&str]| {
                keys.iter()
                    .find_map(|k| row[k].as_str())
                    .unwrap_or("")
                    .to_string()
            };
            let week_text = field(&["zcd", "qsjsz"]);
            let weeks = if week_text.is_empty() {
                Vec::new()
            } else {
                weeks(&week_text)?
            };
            let scheduled = key == "kbList";
            let (day, first, last) = if scheduled {
                let day = number(&row["xqj"])?;
                let p = field(&["jcs"]);
                let m = re!(r"^(\d+)(?:-(\d+))?$")
                    .captures(&p)
                    .ok_or_else(Error::parse)?;
                let first = m[1].parse::<usize>().map_err(|_| Error::parse())?;
                let last = m
                    .get(2)
                    .map(|n| n.as_str().parse::<usize>())
                    .transpose()
                    .map_err(|_| Error::parse())?
                    .unwrap_or(first);
                if !(1..=7).contains(&day)
                    || first == 0
                    || last < first
                    || last > 30
                    || weeks.is_empty()
                {
                    return Err(Error::parse());
                }
                (Some(day), Some(first), Some(last))
            } else {
                (None, None, None)
            };
            let mut item = Lesson {
                key: String::new(),
                name: field(&["kcmc"]),
                course_code: field(&["kch"]),
                teacher: field(&["xm", "jsxm"]),
                location: field(&["cdmc"]),
                campus_id: field(&["xqh_id"]),
                campus: field(&["xqmc"]),
                day,
                start_period: first,
                end_period: last,
                weeks,
                week_text,
                note: if scheduled {
                    field(&["xkbz"])
                } else {
                    field(&["xkbz", "qtkcgs", "sjkcgs"])
                },
            };
            if item.name.is_empty() {
                return Err(Error::parse());
            }
            item.key = digest(serde_json::to_vec(&item)?);
            if seen.insert(item.key.clone()) {
                result.push(item)
            }
        }
    }
    Ok(result)
}
fn calendar(source: &str, today: &str) -> (Option<String>, HashMap<String, (String, usize)>) {
    let html = Html::parse_document(source);
    let mut dates = HashMap::new();
    let (mut current, mut prior) = (None, BTreeSet::new());
    for t in html.select(&selector("table")) {
        let Some(head) = t.select(&selector("thead")).next() else {
            continue;
        };
        let title = text(head).split_whitespace().collect::<String>();
        let Some(m) = re!(r"(20\d\d)-(20\d\d)学年([12])学期").captures(&title) else {
            continue;
        };
        let code = format!("{}-{}-{}", &m[1], &m[2], &m[3]);
        if !valid_term(&code) {
            continue;
        }
        let mut spans = re!(r"\d{4}-\d{2}-\d{2}").find_iter(&title);
        let start = spans.next().map(|m| m.as_str());
        let end = spans.next().map(|m| m.as_str());
        if start.is_none_or(|d| d <= today) {
            prior.insert(code.clone());
        }
        if start.is_some_and(|d| d <= today) && end.is_some_and(|d| d >= today) && current.is_none()
        {
            current = Some(code.clone())
        }
        let Some(line) = head.select(&selector("tr")).last() else {
            continue;
        };
        let weeks = line
            .select(&selector("th"))
            .map(|e| text(e).parse::<usize>().unwrap_or_default())
            .collect::<Vec<_>>();
        let Some(index) = weeks.iter().position(|w| *w == 1) else {
            continue;
        };
        let Some(row) = t.select(&selector("tbody tr")).next() else {
            continue;
        };
        let Some(date) = row
            .select(&selector("td"))
            .nth(index)
            .and_then(|e| e.attr("id"))
        else {
            continue;
        };
        let max = weeks.into_iter().max().unwrap_or(1);
        if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok() && max <= 60 {
            dates.insert(code, (date.into(), max));
        }
    }
    (current.or_else(|| prior.pop_last()), dates)
}
fn page_term(page: &str) -> Result<String> {
    let html = Html::parse_document(page);
    let year = attr(&html, "#xnm option[selected]", "value").ok_or_else(Error::parse)?;
    let semester = attr(&html, "#xqm option[selected]", "value").ok_or_else(Error::parse)?;
    term(year, semester)
}
const INDEX: &str = "/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151";
pub(super) async fn query(s: &Session, code: &str) -> Result<Value> {
    let (year, semester) = split(code);
    let v = s
        .query(
            "/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151",
            INDEX,
            &[
                ("xnm", year),
                ("xqm", semester),
                ("kzlx", "ck"),
                ("xsdm", ""),
                ("kclbdm", ""),
                ("kclxdm", ""),
            ],
        )
        .await?;
    if string(&v["xsxx"]["XNM"]) != year || string(&v["xsxx"]["XQM"]) != semester {
        return Err(Error::parse());
    }
    Ok(v)
}
pub(super) async fn fetch(
    s: &Session,
    requested: Option<&str>,
    latest: Option<&str>,
) -> Result<Vec<Schedule>> {
    let html = s
        .page("/xtgl/index_cxAreaFive.html")
        .await
        .unwrap_or_default();
    let today = (chrono::Utc::now() + chrono::Duration::hours(8))
        .format("%F")
        .to_string();
    let (current, dates) = calendar(&html, &today);
    let mut codes = BTreeSet::new();
    if let Some(code) = requested {
        codes.insert(code.to_string());
    } else {
        codes.extend(current);
        codes.extend(latest.filter(|v| valid_term(v)).map(str::to_owned));
        match s.page(INDEX).await.and_then(|html| page_term(&html)) {
            Ok(c) => {
                codes.insert(c);
            }
            Err(err) if codes.is_empty() || err.status.as_u16() == 401 => return Err(err),
            _ => (),
        }
    }
    let first = codes.last().ok_or_else(Error::parse)?.to_owned();
    let mut initial = query(s, &first).await?;
    if requested.is_none()
        && let Ok(y) = number(&initial["xsxx"]["NJDM_ID"])
        && y >= 2000
    {
        let last = first[0..4].parse::<usize>().map_err(|_| Error::parse())?;
        for year in y..=last {
            for n in 1..=2 {
                let item = format!("{year}-{}-{n}", year + 1);
                if item < first {
                    codes.insert(item);
                }
            }
        }
    }
    let mut batch = Vec::new();
    for code in codes.into_iter().rev() {
        let v = if first == code {
            initial.take()
        } else {
            query(s, &code).await?
        };
        let lessons = match lessons(&v) {
            Err(e) if e.code == "TIMETABLE_NOT_OPEN" && requested.is_none() => continue,
            r => r?,
        };
        let (year, semester) = split(&code);
        let mut periods = Vec::new();
        let campus = lessons
            .iter()
            .filter(|l| l.day.is_some())
            .map(|l| l.campus_id.as_str())
            .collect::<BTreeSet<_>>();
        for id in campus {
            let data = s
                .query(
                    "/kbcx/xskbcx_cxRjc.html",
                    INDEX,
                    &[("xnm", year), ("xqm", semester), ("xqh_id", id)],
                )
                .await?;
            for p in data.as_array().ok_or_else(Error::parse)? {
                let period = number(&p["jcmc"])?;
                let start_time = string(&p["qssj"]);
                let end_time = string(&p["jssj"]);
                if !(1..=30).contains(&period)
                    || ![&start_time, &end_time]
                        .iter()
                        .all(|v| re!(r"^\d\d:\d\d$").is_match(v))
                {
                    return Err(Error::parse());
                }
                periods.push(Period {
                    campus_id: id.into(),
                    period,
                    start_time,
                    end_time,
                });
            }
        }
        let calendar = dates.get(&code);
        let max_week = lessons
            .iter()
            .flat_map(|l| &l.weeks)
            .copied()
            .max()
            .unwrap_or(1)
            .max(calendar.map_or(1, |v| v.1));
        batch.push(Schedule {
            term: Calendar {
                year: year.parse().map_err(|_| Error::parse())?,
                semester: if semester == "3" { 1 } else { 2 },
                code,
                start_date: calendar.map(|v| v.0.clone()),
                max_week,
            },
            lessons,
            periods,
        });
    }
    if batch.is_empty() {
        return Err(unopened());
    }
    Ok(batch)
}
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
    #[test]
    fn weeks_support_parity_ranges_and_punctuation() {
        assert_eq!(
            weeks("第1-6周（单），4周、6-8周(双)").unwrap(),
            vec![1, 3, 4, 5, 6, 8]
        );
        for raw in ["1-0周", "0周", "9-3", "时间未定", "1-2-3"] {
            assert!(weeks(raw).is_err());
        }
    }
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
