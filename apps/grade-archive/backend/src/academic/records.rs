use super::{
    session::{Session, millis},
    term, valid_term,
};
use crate::{
    Error, Result, Value,
    grades::{Course, rule},
    json,
    transport::{number, string},
};
use std::collections::{BTreeSet, HashSet};

fn parse_grades(data: &Value) -> Result<Vec<Course>> {
    let rows = data["items"].as_array().ok_or_else(Error::parse)?;
    if data.get("totalCount").is_some() && number(&data["totalCount"])? != rows.len() {
        return Err(Error::parse());
    }
    rows.iter()
        .map(|r| {
            let required = |k: &str| {
                let s = string(&r[k]);
                if s.is_empty() {
                    Err(Error::parse())
                } else {
                    Ok(s)
                }
            };
            let code = term(&required("xnm")?, &required("xqm")?)?;
            let external = format!("{code}:{}", required("jxb_id")?);
            let credits = required("xf")?.parse::<f64>().map_err(|_| Error::parse())?;
            if !credits.is_finite() || credits <= 0. {
                return Err(Error::parse());
            }
            let score = required("cj")?;
            let category = Some(string(&r["kcxzmc"])).filter(|c| !c.is_empty());
            Ok(Course {
                id: format!("jwgl:{external}"),
                external_id: Some(external),
                course_code: Some(required("kch")?),
                name: required("kcmc")?,
                term_code: code.clone(),
                term_name: code,
                score_numeric: score.parse::<f64>().ok().filter(|v| v.is_finite()),
                score_text: Some(score),
                credits,
                inclusion_status: rule(category.as_deref()).into(),
                category,
                inclusion_source: "rule".into(),
                source: "jwgl".into(),
            })
        })
        .collect()
}
async fn query(s: &Session, code: Option<&str>) -> Result<Vec<Course>> {
    let (year, semester) = code.map(super::split).unwrap_or(("", ""));
    let url = s
        .base
        .join("/cjcx/cjcx_cxDgXscj.html?doType=query&gnmkdm=N305005")?;
    let result = s
        .json(s.http.post(url).form(&[
            ("xnm", year),
            ("xqm", semester),
            ("_search", "false"),
            ("nd", &millis()),
            ("queryModel.showCount", "5000"),
            ("queryModel.currentPage", "1"),
            ("queryModel.sortName", ""),
            ("queryModel.sortOrder", "asc"),
            ("time", "0"),
        ]))
        .await?;
    checked_page(&result)
}
fn checked_page(result: &Value) -> Result<Vec<Course>> {
    let rows = parse_grades(result)?;
    // An explicit zero count is valid for a new student. A bare empty array
    // from an incomplete response must never replace a saved transcript.
    if rows.is_empty() && result.get("totalCount").is_none() {
        return Err(Error::parse());
    }
    Ok(rows)
}
pub(super) async fn fetch_transcript(s: &Session) -> Result<Vec<Course>> {
    let summary = query(s, None).await?;
    let terms = summary
        .iter()
        .map(|c| c.term_code.as_str())
        .collect::<BTreeSet<_>>();
    let mut detailed = Vec::new();
    for t in terms {
        let rows = query(s, Some(t)).await?;
        if rows.iter().any(|r| r.term_code != t) {
            return Err(Error::parse());
        }
        detailed.extend(rows);
    }
    let expected = summary.iter().map(|c| &c.id).collect::<HashSet<_>>();
    let actual = detailed.iter().map(|c| &c.id).collect::<HashSet<_>>();
    if expected.len() != summary.len() || actual.len() != detailed.len() || expected != actual {
        return Err(Error::parse());
    }
    Ok(detailed)
}

pub(super) async fn fetch_rankings(s: &Session, user: &str) -> Value {
    let preview = rankings(s, user, "2").await;
    let result = rankings(s, user, "1").await;
    let denied = [&preview, &result]
        .iter()
        .any(|res| res.as_ref().is_err_and(|e| e.code == "RANKINGS_DENIED"));
    json!({"preview": preview.ok(), "result": result.ok(), "denied": denied})
}

fn ranking_page(data: &Value) -> Result<(&Vec<Value>, usize)> {
    if data
        .as_str()
        .is_some_and(|msg| msg.contains("访问") && msg.contains("权限"))
    {
        return Err(Error::new(403, "RANKINGS_DENIED", "教务暂未授权查询排名"));
    }
    Ok((
        data["items"].as_array().ok_or_else(Error::parse)?,
        number(&data["totalCount"])?,
    ))
}

const METRICS: [&str; 4] = ["weighted", "average", "weightedGpa", "averageGpa"];
pub fn valid_rank(v: &Value) -> bool {
    let positive = |x: &Value| x.is_null() || x.as_u64().is_some_and(|n| n > 0);
    valid_term(&string(&v["termCode"]))
        && re!(r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$").is_match(&string(&v["recordedAt"]))
        && positive(&v["majorSize"])
        && positive(&v["classSize"])
        && METRICS.iter().all(|k| {
            let m = &v[k];
            m.is_object()
                && m.get("value").is_some_and(|x| x.is_number() || x.is_null())
                && m.get("majorRank").is_some_and(positive)
                && m.get("classRank").is_some_and(positive)
                && m.get("majorPercent")
                    .is_some_and(|v| v.is_null() || re!(r"^\d+(\.\d+)?%$").is_match(&string(v)))
        })
}
fn rank(row: &Value, name: &str, kind: &str) -> Result<Value> {
    if row["XH"] != name || string(&row["TJLX"]) != kind {
        return Err(Error::parse());
    }
    let field = |key: &str| -> Result<Value> {
        let v = &row[key];
        if v.is_null() || v == "" || v == "--" {
            return Ok(Value::Null);
        }
        let text = string(v);
        if !re!(r"^[0-9]+(\.[0-9]+)?$").is_match(&text) {
            return Err(Error::parse());
        }
        if let Ok(n) = text.parse::<u64>() {
            return Ok(n.into());
        }
        let n = text.parse::<f64>().map_err(|_| Error::parse())?;
        if !n.is_finite() {
            return Err(Error::parse());
        }
        Ok(json!(n))
    };
    let metric = |a: &str, b: &str, c: &str, d: &str| -> Result<Value> {
        let percent = &row[d];
        Ok(
            json!({"value":field(a)?,"majorRank":field(b)?,"classRank":field(c)?,"majorPercent":if percent==""||percent=="--"{&Value::Null}else{percent}}),
        )
    };
    let item = json!({"termCode":term(&string(&row["XNM"]),&string(&row["XQM"]))?,"recordedAt":row["CZSJ"],
        "majorSize":field("NJZYRS")?,"classSize":field("BJRS")?,
        "weighted":metric("JQCJ","PM","BJJQCJPM","JQPMBFB")?,"average":metric("PJCJ","PJCJPM","BJPJCJPM","PJCJPMBFB")?,
        "weightedGpa":metric("JQJD","JQJDPM","BJJQJDPM","JQJDPMBFB")?,"averageGpa":metric("PJJD","PJJDPM","BJPJJDPM","PJJDPMBFB")?});
    if !valid_rank(&item)
        || METRICS
            .iter()
            .all(|k| item[k]["majorRank"].is_null() && item[k]["classRank"].is_null())
    {
        return Err(Error::parse());
    }
    Ok(item)
}
async fn rankings(s: &Session, user: &str, kind: &str) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    let mut total = None;
    for page in 1usize.. {
        let data = s
            .query(
                "/cjpmtj/cjpmtj_cxLnCjpmtjIndex.html?doType=query&gnmkdm=N309110",
                "/cjpmtj/cjpmtj_cxLnCjpmtjIndex.html?gnmkdm=N309110",
                &[
                    ("xnm", ""),
                    ("xqm", ""),
                    ("tjlx", kind),
                    ("tjkssj", ""),
                    ("sfzx", ""),
                    ("xjzt", ""),
                    ("zyfx_id", ""),
                    ("_search", "false"),
                    ("nd", &millis()),
                    ("time", "0"),
                    ("queryModel.showCount", "100"),
                    ("queryModel.currentPage", &page.to_string()),
                    ("queryModel.sortName", "xnmc,xqmc,njmc,zymc,pm"),
                    ("queryModel.sortOrder", "asc"),
                ],
            )
            .await?;
        let (items, count) = ranking_page(&data)?;
        if total.is_some_and(|n| n != count)
            || rows.len() + items.len() > count
            || items.is_empty() && count > 0
        {
            return Err(Error::parse());
        }
        total = Some(count);
        for item in items {
            rows.push(rank(item, user, kind)?)
        }
        if rows.len() == count {
            break;
        }
    }
    rows.sort_by_cached_key(|v| {
        std::cmp::Reverse((string(&v["termCode"]), string(&v["recordedAt"])))
    });
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn grade(course: &str, score: &str) -> Value {
        json!({"xnm":"2026","xqm":"12","jxb_id":course,"xf":"2.5","cj":score,"kcmc":"测试课","kch":course,"kcxzmc":"专业选修课"})
    }
    #[test]
    fn distinguish_empty_transcript_from_incomplete_reply() {
        assert_eq!(
            checked_page(&json!({"items":[]})).unwrap_err().code,
            "PARSER_CHANGED"
        );
        assert!(
            checked_page(&json!({"items":[],"totalCount":0}))
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn grades_keep_zero_and_pass_distinct() {
        let rows = parse_grades(
            &json!({"totalCount":"3","items":[grade("a","0"),grade("b","通过"),grade("c","95.2")]}),
        )
        .unwrap();
        assert_eq!(rows[0].score_numeric, Some(0.));
        assert_eq!(rows[1].score_numeric, None);
        assert_eq!(rows[2].score_numeric, Some(95.2));
        assert_eq!(rows[0].term_code, "2026-2027-2");
        assert!(parse_grades(&json!({"items":[grade("a","90")],"totalCount":2})).is_err());
        assert!(parse_grades(&json!({"items":[{"kcmc":"缺少关键字段"}]})).is_err());
    }
    #[test]
    fn ranking_access_denial_is_not_an_empty_result_or_a_sign_in_failure() {
        assert_eq!(
            ranking_page(&json!("没有访问权限!")).unwrap_err().code,
            "RANKINGS_DENIED"
        );
        assert_eq!(
            ranking_page(&json!("服务器错误")).unwrap_err().code,
            "PARSER_CHANGED"
        );
        assert_eq!(
            ranking_page(&json!({"items":[],"totalCount":0})).unwrap().1,
            0
        );
    }
    fn example_rank() -> Value {
        json!({"XH":"test","TJLX":"2","XNM":"2026","XQM":"12","CZSJ":"2027-03-01 11:01:03","JQCJ":"92.1","PM":"5","NJZYRS":"100","JQPMBFB":"5%"})
    }
    #[test]
    fn ranking_has_an_owner_and_a_statistics_type() {
        let row = example_rank();
        assert!(rank(&row, "other", "2").is_err());
        assert!(rank(&row, "test", "1").is_err());
        let r = rank(&row, "test", "2").unwrap();
        assert_eq!(r["weighted"]["majorRank"], 5);
        assert_eq!(r["termCode"], "2026-2027-2");
        let mut bad = row;
        bad["PM"] = 0.into();
        assert!(rank(&bad, "test", "2").is_err());
    }
    #[test]
    fn failed_history_replacement_is_atomic_and_stale_rank_is_kept() {
        let (_dir, app) = crate::tests::fixture();
        let mut db = app.db.lock();
        let start = |db: &rusqlite::Connection| {
            db.query_row(
                "INSERT INTO sync_runs(started_at,status) VALUES('now','running') RETURNING id",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };
        let ranking = rank(&example_rank(), "test", "2").unwrap();
        let new = |score: &str| parse_grades(&json!({"items":[grade("a",score)]})).unwrap();
        let id = start(&db);
        crate::grades::replace(
            &mut db,
            id,
            "test",
            new("90"),
            Some(json!({"preview":[ranking],"result":[]})),
        )
        .unwrap();
        let id = start(&db);
        let mut duplicate = new("78");
        duplicate.extend(new("70"));
        assert!(crate::grades::replace(&mut db, id, "test", duplicate, None).is_err());
        assert_eq!(
            crate::grades::list(&db).unwrap()[0].score_numeric,
            Some(90.)
        );
        assert!(crate::grades::replace(&mut db, 999, "other", new("82"), None).is_err());
        assert_eq!(
            crate::db::get(&db, "username").unwrap().as_deref(),
            Some("test")
        );
        assert_eq!(
            crate::grades::list(&db).unwrap()[0].score_numeric,
            Some(90.)
        );
        let v = crate::grades::replace(
            &mut db,
            id,
            "test",
            new("96"),
            Some(json!({"preview":[],"result":null})),
        )
        .unwrap();
        assert_eq!(v["rankingsIncomplete"], true);
        let text = crate::db::get(&db, &format!("grade_rankings:{}", crate::digest("test")))
            .unwrap()
            .unwrap();
        let saved: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(saved["preview"]["stale"], true);
        assert_eq!(saved["preview"]["rows"][0], ranking);
        let id = start(&db);
        crate::grades::replace(&mut db, id, "test", new("97"), None).unwrap();
        let before = crate::db::get(&db, &format!("grade_rankings:{}", crate::digest("test")))
            .unwrap()
            .unwrap();
        assert_eq!(before, text);
        let count_runs = || {
            db.query_row("SELECT COUNT(*) FROM sync_runs", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        let attempts = count_runs();
        let recovered = json!({"preview":[ranking],"result":[]});
        assert!(!crate::grades::save_rankings(&db, "test", &recovered).unwrap());
        assert_eq!(attempts, count_runs());
        assert_eq!(
            crate::grades::list(&db).unwrap()[0].score_numeric,
            Some(97.)
        );
    }
}
