use super::Course;
use crate::{
    Result, Value,
    db::{Db, rows},
    json,
};
use rusqlite::OptionalExtension;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

struct Title {
    raw: String,
    clean: String,
    term: Option<String>,
}
fn key(name: &str) -> String {
    let value = re!(r"置顶\s*$").replace(name, "");
    re!(r"[\s·・]").replace_all(&value, "").to_lowercase()
}
fn title(name: &str) -> Title {
    let raw = name.nfkc().collect::<String>();
    let pattern = re!(r"\(([0-9]{4}-[0-9]{4}-[12])\s*(?:全部课堂)?\)");
    let term = pattern.captures(&raw).map(|m| m[1].to_string());
    let no_term = pattern.replace_all(&raw, "");
    let no_term = re!(r"\s*(?:—+|--+)\s*本科生\s*$").replace(&no_term, "");
    let clean = key(&re!(r"\s+(?:周|星期)[一二三四五六日天]\s*$").replace(&no_term, ""));
    Title {
        raw: key(&raw),
        clean,
        term,
    }
}
type Reference = (Title, String);
fn selected_term(name: &str, timetable: &[Reference], grades: &[Reference]) -> Option<String> {
    let t = title(name);
    let eligible = |row: &&Reference| t.term.as_ref().is_none_or(|code| code == &row.1);
    let only = |v: Vec<&Reference>| {
        let terms: HashSet<_> = v.into_iter().map(|(_, term)| term.clone()).collect();
        if terms.len() == 1 {
            terms.into_iter().next()
        } else {
            None
        }
    };
    for clean in [false, true] {
        for source in [timetable, grades] {
            let found: Vec<_> = source
                .iter()
                .filter(eligible)
                .filter(|(other, _)| {
                    if clean {
                        other.clean == t.clean
                    } else {
                        other.raw == t.raw
                    }
                })
                .collect();
            if !found.is_empty() {
                return only(found);
            }
        }
    }
    let suffix = re!(r"[ivx]+$");
    if suffix.is_match(&t.clean) {
        return None;
    }
    let candidates: Vec<_> = timetable
        .iter()
        .filter(eligible)
        .filter(|(other, _)| other.clean != t.clean && suffix.replace(&other.clean, "") == t.clean)
        .collect();
    if candidates
        .iter()
        .map(|(t, _)| &t.clean)
        .collect::<HashSet<_>>()
        .len()
        != 1
    {
        return None;
    }
    only(candidates)
}
fn references(db: &Db) -> Result<(Vec<Reference>, Vec<Reference>)> {
    let refs = |sql: &str| -> Result<Vec<Reference>> {
        Ok(rows(&db.lock(), sql, [])?
            .into_iter()
            .map(|v| {
                (
                    title(v["name"].as_str().unwrap_or("")),
                    v["term_code"].as_str().unwrap_or("").into(),
                )
            })
            .collect())
    };
    let timetable = refs(
        "SELECT DISTINCT l.name,r.term_code FROM timetable_revisions r JOIN timetable_lessons l ON r.id=l.revision_id WHERE r.id IN (SELECT max(id) FROM timetable_revisions GROUP BY term_code)",
    )?;
    let grades = refs("SELECT DISTINCT name,term_code FROM courses")?;
    Ok((timetable, grades))
}

// A newly published timetable may already be the portal default while classes
// for the previous term are still running. Use the same dates as the timetable.
pub fn current_courses(list: &[Course], db: &Db, today: &str) -> Result<Vec<String>> {
    let dated: Option<String> = db
        .lock()
        .query_row(
            "SELECT code FROM timetable_terms WHERE start_date <= ?1
         AND julianday(?1) - julianday(start_date) < 7 * max_week
         ORDER BY code DESC LIMIT 1",
            [today],
            |r| r.get(0),
        )
        .optional()?;
    let Some(term) = dated.or(db.get("timetable_current_term")?) else {
        return Ok(vec![]);
    };
    let (timetable, grades) = references(db)?;
    Ok(list
        .iter()
        .filter(|c| {
            // Course titles from the teacher can explicitly disambiguate repeat classes.
            title(&c.name)
                .term
                .or_else(|| selected_term(&c.name, &timetable, &grades))
                .as_ref()
                == Some(&term)
        })
        .map(|c| c.id.clone())
        .collect())
}

pub fn labels(list: &[Course], db: &Db, suggest: bool) -> Result<(Vec<Value>, Vec<String>)> {
    let mut counts = HashMap::new();
    let titles: Vec<_> = list
        .iter()
        .map(|c| {
            let name = re!(r"\s*置顶\s*$").replace(&c.name, "").trim().to_string();
            *counts.entry(name.clone()).or_insert(0) += 1;
            name
        })
        .collect();
    let mut selected = Vec::new();
    if suggest {
        let (timetable, grades) = references(db)?;
        let matched: Vec<_> = list
            .iter()
            .zip(&titles)
            .filter_map(|(c, t)| {
                selected_term(t, &timetable, &grades).map(|term| (c.id.clone(), term))
            })
            .collect();
        if let Some(latest) = matched.iter().map(|(_, t)| t).max() {
            selected = matched
                .iter()
                .filter(|(_, t)| t == latest)
                .map(|(id, _)| id.clone())
                .collect();
        }
    }
    let labels = list
        .iter()
        .zip(titles)
        .map(|(c, name)| {
            let label = if counts[&name] > 1 {
                format!("{name}（班级 {}）", c.class_id)
            } else {
                name
            };
            json!({"id":c.id,"name":label})
        })
        .collect();
    Ok((labels, selected))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn homework_follows_the_teaching_dates_and_original_course_name() {
        let (_tmp, app) = crate::tests::fixture();
        let db = &app.db;
        db.set("timetable_current_term", "2026-2027-2").unwrap();
        db.lock()
            .execute_batch(
                "
          INSERT INTO timetable_terms VALUES('2026-2027-1',2026,1,'2026-09-07',23,NULL);
          INSERT INTO timetable_terms VALUES('2026-2027-2',2026,2,'2027-03-01',20,NULL);
          INSERT INTO timetable_revisions VALUES(1,'2026-2027-1','now','f',NULL,23,1,0,0);
          INSERT INTO timetable_lessons VALUES(1,'k','算法设计与分析','','','','','',1,1,2,'','');
        ",
            )
            .unwrap();
        let classes: Vec<_> = [
            "算法设计与分析——本科生",
            "语言（2026-2027-2）",
            "算法设计与分析（2024-2025-1）",
            "未知",
        ]
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let mut c = crate::learning::tests::course();
            c.id = i.to_string();
            c.name = name.to_string();
            c
        })
        .collect();
        assert_eq!(current_courses(&classes, db, "2026-12-30").unwrap(), ["0"]);
        assert_eq!(current_courses(&classes, db, "2027-03-01").unwrap(), ["1"]);
    }

    #[test]
    fn normalization_keeps_ambiguous_levels_and_terms_unselected() {
        let a = "2025-2026-1";
        let b = "2026-2027-2";
        let t = vec![
            (title("数字逻辑Ⅰ"), a.to_string()),
            (title("数字逻辑Ⅱ"), b.to_string()),
        ];
        assert_eq!(selected_term("数字逻辑", &t, &[]), None);
        assert_eq!(
            selected_term("数字逻辑（2025-2026-1 全部课堂）", &t, &[]).as_deref(),
            Some(a)
        );
        assert_eq!(
            selected_term("数字逻辑II 置顶", &t, &[]).as_deref(),
            Some(b)
        );
        assert_eq!(selected_term("数字逻辑II（2025-2026-1）", &t, &[]), None);
    }
}
