use super::{Lead, Notice, Preferences};
use crate::{Result, Value, db, digest, transport::string};
use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone, Utc};
use rusqlite::{Connection, params};
use std::collections::BTreeMap;

pub(super) struct Delivery {
    pub(super) owner: String,
    pub(super) library: Option<String>,
    pub(super) notice: Notice,
    starts: i64,
}
impl Delivery {
    pub(super) fn claim(&self, db: &Connection) -> Result<bool> {
        Ok(db.execute(
            "INSERT OR IGNORE INTO reminder_receipts(identifier,starts) VALUES(?,?)",
            params![self.notice.id, self.starts],
        )? == 1)
    }
    pub(super) fn release(&self, db: &Connection) -> Result<()> {
        db.execute(
            "DELETE FROM reminder_receipts WHERE identifier=?",
            [&self.notice.id],
        )?;
        Ok(())
    }
}

pub(super) fn cache_tasks(db: &Connection, library: &str, items: &Value) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute("DELETE FROM reminder_tasks WHERE library=?", [library])?;
    tx.execute(
        "DELETE FROM reminder_tasks WHERE starts<?",
        [Utc::now().timestamp() - 60],
    )?;
    for task in items.as_array().into_iter().flatten() {
        if task["estimated"] != false || task["state"] != "pending" {
            continue;
        }
        let Some(stamp) = task["at"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        else {
            continue;
        };
        tx.prepare_cached(
            "INSERT OR REPLACE INTO reminder_tasks(library,task_id,starts,title) VALUES(?,?,?,?)",
        )?
        .execute(params![
            library,
            string(&task["id"]),
            stamp.timestamp(),
            string(&task["title"])
        ])?;
    }
    tx.commit()?;
    Ok(())
}

fn shanghai() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).unwrap()
}

// The official exam field contains local civil time, sometimes with a weekday or parentheses.
fn clock(raw: &str) -> Option<i64> {
    let date = re!(r"(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})").captures(raw)?;
    let day = NaiveDate::from_ymd_opt(
        date[1].parse().ok()?,
        date[2].parse().ok()?,
        date[3].parse().ok()?,
    )?;
    let part = &raw[date.get(0)?.end()..];
    let time = re!(r"(?:^|[^\d])(\d{1,2})[:：](\d\d)(?:$|[^\d])").captures(part)?;
    let value = day.and_hms_opt(time[1].parse().ok()?, time[2].parse().ok()?, 0)?;
    Some(shanghai().from_local_datetime(&value).single()?.timestamp())
}
fn label(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect()
}
struct Event {
    source: &'static str,
    code: String,
    name: String,
    starts: i64,
    place: String,
    lead: Lead,
}
fn local_events(
    db: &Connection,
    user: &str,
    owner: &str,
    library: Option<&str>,
    prefs: Preferences,
    now: i64,
) -> Result<Vec<Event>> {
    let mut events = Vec::new();
    if let Some(lead) = prefs.lesson
        && !user.is_empty()
    {
        // Use only the most recent revision per semester. A campus can have its own period times.
        let rows = db::rows(
            db,
            r#"
          SELECT l.course_code AS code, l.name, l.location,
                 date(r.start_date, printf('+%d days', 7*(w.week-1)+l.day-1)) || ' ' || p.start_time AS starts
          FROM timetable_revisions r
          JOIN reminder_term_owners o ON o.term=r.term_code
          JOIN timetable_lessons l ON l.revision_id=r.id
          JOIN timetable_weeks w ON w.revision_id=r.id AND w.lesson_key=l.key
          JOIN timetable_periods p ON p.revision_id=r.id AND p.campus_id=l.campus_id AND p.period=l.start_period
          WHERE o.owner=? AND l.day BETWEEN 1 AND 7 AND r.start_date IS NOT NULL
          AND r.id IN (SELECT MAX(id) FROM timetable_revisions GROUP BY term_code)
          AND date(r.start_date, printf('+%d days', 7*(w.week-1)+l.day-1))
              BETWEEN date(?, 'unixepoch', '+8 hours') AND COALESCE(date(?, 'unixepoch', '+8 hours'), '9999-12-31')
        "#,
            params![owner, now - 60, now + i64::from(lead.minutes) * 60 + 60],
        )?;
        for row in rows {
            if let Some(starts) = clock(&string(&row["starts"])) {
                events.push(Event {
                    source: "上课",
                    code: string(&row["code"]),
                    name: string(&row["name"]),
                    place: string(&row["location"]),
                    starts,
                    lead,
                });
            }
        }
    }
    if let Some(lead) = prefs.exam {
        if !user.is_empty() {
            for row in db::rows(
                db,
                "SELECT exams FROM exam_snapshots WHERE username=?",
                [user],
            )? {
                let exams: Vec<Value> = serde_json::from_str(&string(&row["exams"]))?;
                for exam in exams {
                    let time = string(&exam["time"]);
                    if ["取消", "待定", "已结束", "已完成"]
                        .iter()
                        .any(|s| time.contains(s))
                    {
                        continue;
                    }
                    if let Some(starts) = clock(&time) {
                        events.push(Event {
                            source: "考试",
                            code: string(&exam["courseCode"]),
                            name: string(&exam["name"]),
                            place: string(&exam["location"]),
                            starts,
                            lead,
                        });
                    }
                }
            }
        }
        if let Some(lib) = library {
            for row in db::rows(
                db,
                "SELECT title,task_id,starts FROM reminder_tasks WHERE library=? AND starts>=?",
                params![lib, now - 60],
            )? {
                if let Some(starts) = row["starts"].as_i64() {
                    events.push(Event {
                        source: "学习通测验",
                        code: string(&row["task_id"]),
                        name: string(&row["title"]),
                        place: String::new(),
                        starts,
                        lead,
                    });
                }
            }
        }
    }
    Ok(events)
}

pub(super) fn due(
    db: &Connection,
    library: Option<&str>,
    prefs: Preferences,
    now: i64,
) -> Result<(Vec<Delivery>, u64)> {
    let user = db::get(db, "username")?.unwrap_or_default();
    let owner = digest(&user);
    let mut next = 60;
    let mut result = BTreeMap::new();
    db.execute(
        "DELETE FROM reminder_receipts WHERE starts<?",
        [now - 86400],
    )?;
    for event in local_events(db, &user, &owner, library, prefs, now)? {
        let fire = event.starts - i64::from(event.lead.minutes) * 60;
        // No backlog on enable. A sleeping computer may catch up until the
        // event begins, and an explicit zero lead gets its start minute.
        if fire < event.lead.since
            || now >= event.starts + if event.lead.minutes == 0 { 60 } else { 0 }
        {
            continue;
        }
        if fire > now {
            next = next.min((fire - now) as u64);
            continue;
        }
        let Some(at) = DateTime::from_timestamp(event.starts, 0) else {
            continue;
        };
        let account = if event.source == "学习通测验" {
            library.unwrap_or_default()
        } else {
            &owner
        };
        let name = label(&event.name);
        if name.is_empty() {
            continue;
        }
        let id = digest(serde_json::to_vec(&(
            account,
            event.source,
            &event.code,
            &name,
            event.starts,
        ))?);
        if db
            .prepare_cached("SELECT 1 FROM reminder_receipts WHERE identifier=?")?
            .exists([&id])?
        {
            continue;
        }
        let when = at
            .with_timezone(&shanghai())
            .format("%m月%d日 %H:%M")
            .to_string();
        let place = label(&event.place);
        let body = if place.is_empty() {
            when
        } else {
            format!("{when} · {place}")
        };
        let title = format!("{}提醒 · {name}", event.source);
        let screen = if event.source == "上课" {
            "timetable"
        } else {
            "exams"
        };
        result.insert(
            (event.starts, id.clone()),
            Delivery {
                owner: owner.clone(),
                library: library.map(String::from),
                notice: Notice {
                    id,
                    title,
                    body,
                    screen,
                },
                starts: event.starts,
            },
        );
    }
    Ok((result.into_values().collect(), next))
}
