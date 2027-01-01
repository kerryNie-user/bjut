use super::Session;
use crate::{
    Result, Value,
    grades::{Course, rule},
    json,
};
use bjut_sdk::jwglxt::Grade;

impl From<Grade> for Course {
    fn from(item: Grade) -> Self {
        let external = format!("{}:{}", item.term_code, item.section_id);
        Self {
            id: format!("jwgl:{external}"),
            external_id: Some(external),
            course_code: Some(item.course_code),
            name: item.name,
            term_name: item.term_code.clone(),
            term_code: item.term_code,
            score_numeric: item.score_numeric,
            score_text: Some(item.score_text),
            credits: item.credits,
            inclusion_status: rule(item.category.as_deref()).into(),
            category: item.category,
            inclusion_source: "rule".into(),
            source: "jwgl".into(),
        }
    }
}
pub(super) async fn fetch_transcript(s: &Session) -> Result<Vec<Course>> {
    Ok(s.grades().await?.into_iter().map(Course::from).collect())
}
pub(super) async fn fetch_rankings(s: &Session) -> Value {
    let ranks = s.rankings().await;
    let denied = ranks.denied();
    json!({"preview":ranks.preview.ok(),"result":ranks.result.ok(),"denied":denied})
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let metric = json!({"value":null,"majorRank":null,"classRank":null,"majorPercent":null});
        let ranking = json!({"termCode":"2026-2027-2","recordedAt":"2027-03-01 11:01:03","majorSize":100,"classSize":null,
            "weighted":{"value":92.1,"majorRank":5,"classRank":null,"majorPercent":"5%"},
            "average":metric,"weightedGpa":metric,"averageGpa":metric});
        let new = |score: &str| {
            vec![Course::from(Grade {
                section_id: "a".into(),
                course_code: "a".into(),
                name: "测试课".into(),
                term_code: "2026-2027-2".into(),
                score_numeric: score.parse().ok(),
                score_text: score.into(),
                credits: 2.5,
                category: Some("专业选修课".into()),
            })]
        };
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
