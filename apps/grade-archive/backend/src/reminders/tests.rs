use super::*;
use crate::{
    Server,
    db::{self, Db},
    digest,
};
use chrono::DateTime;
use rusqlite::Connection;
use std::cell::RefCell;

fn app(root: &std::path::Path) -> App {
    Server::open(root.join("test.sqlite"), root.into()).unwrap()
}
fn at(raw: &str) -> i64 {
    DateTime::parse_from_rfc3339(raw).unwrap().timestamp()
}
fn lead(minutes: u32) -> Option<Lead> {
    Some(Lead { minutes, since: 0 })
}
fn school(db: &Connection) {
    db::set(db, "username", "student").unwrap();
    db.execute_batch(r#"
        INSERT INTO timetable_terms VALUES('2026-2027-1',2026,1,'2026-12-21',2,'stamp');
        INSERT INTO timetable_revisions VALUES(1,'2026-2027-1','now','fp','2026-12-21',2,1,1,0);
        INSERT INTO timetable_lessons VALUES(1,'lesson','课程1','course1','教师','教室1','campus','校园',1,1,2,'1-2周','备注');
        INSERT INTO timetable_periods VALUES(1,'campus',1,'08:00','08:45');
        INSERT INTO timetable_periods VALUES(1,'other',1,'08:15','09:00');
        INSERT INTO timetable_weeks VALUES(1,'lesson',2);
        INSERT INTO exam_snapshots VALUES(1,'student','2026-2027-1','2026-2027-1','[]','stamp',
            '[{"name":"课程2","time":"2026-12-28(08:15-09:45)","location":"考场1","seat":"08"},
            {"name":"课程3","time":"2026年12月28日 周一 08：15 已取消"},
            {"name":"课程4","time":"时间待定"},
            {"name":"课程5","time":"2026-12-28(08:15-09:45) 已完成"}]');
    "#).unwrap();
    db.execute(
        "INSERT INTO reminder_term_owners VALUES('2026-2027-1',?)",
        [digest("student")],
    )
    .unwrap();
}

#[tokio::test]
async fn no_implicit_timing_no_permission_prompt_and_invalid_inputs_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(dir.path());
    assert_eq!(
        read(State(app.clone())).await.unwrap().0,
        json!({"lessonMinutes":null,"examMinutes":null,"issue":null})
    );
    assert!(
        tick(&app, 1, async |_| panic!("disabled"))
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        test_notice(State(app.clone()), Input(json!({})))
            .await
            .is_err()
    );
    for input in [
        json!({}),
        json!({"lessonMinutes":null}),
        json!({"lessonMinutes":-3,"examMinutes":null}),
        json!({"lessonMinutes":0.5,"examMinutes":null}),
        json!({"lessonMinutes":null,"examMinutes":4294967296u64}),
        json!({"lessonMinutes":0,"examMinutes":1,"unknown":true}),
    ] {
        assert!(
            apply(&app, input, async |_| panic!("invalid input"))
                .await
                .is_err()
        );
    }
    assert!(app.db.get(KEY).unwrap().is_none());
}

#[tokio::test]
async fn explicit_changes_survive_restart_and_disabling_works_even_after_revocation() {
    let dir = tempfile::tempdir().unwrap();
    {
        let server = app(dir.path());
        let values = json!({"lessonMinutes":15,"examMinutes":120});
        let result = apply(&server, values.clone(), async |ask| {
            assert!(ask);
            Err(unavailable())
        })
        .await;
        assert_eq!(result.unwrap_err().code, "NOTIFICATIONS_UNAVAILABLE");
        assert!(!Preferences::load(&server).unwrap().enabled());
        let saved = apply(&server, values, async |ask| {
            assert!(ask);
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(saved.0["lessonMinutes"], 15);
        assert_eq!(saved.0["examMinutes"], 120);
    }
    let server = app(dir.path());
    let old = Preferences::load(&server).unwrap();
    assert_eq!(old.lesson.unwrap().minutes, 15);
    let _ = apply(
        &server,
        json!({"lessonMinutes":null,"examMinutes":120}),
        async |_| panic!("off"),
    )
    .await
    .unwrap();
    let next = Preferences::load(&server).unwrap();
    assert!(next.lesson.is_none());
    assert_eq!(next.exam, old.exam);
    let _ = apply(
        &server,
        json!({"lessonMinutes":null,"examMinutes":null}),
        async |_| panic!("off"),
    )
    .await
    .unwrap();
    assert!(!Preferences::load(&server).unwrap().enabled());
}

#[tokio::test]
async fn independent_times_are_local_and_restarts_and_retries_do_not_duplicate() {
    let dir = tempfile::tempdir().unwrap();
    let fired = RefCell::new(Vec::new());
    let send = async |notice: &Notice| {
        fired
            .borrow_mut()
            .push((notice.title.clone(), notice.body.clone(), notice.screen));
        Ok(())
    };
    let now = at("2026-12-28T07:45:00+08:00");
    {
        let server = app(dir.path());
        school(&server.db.lock());
        let prefs = Preferences {
            lesson: lead(15),
            exam: lead(30),
        };
        server
            .db
            .set(KEY, &serde_json::to_string(&prefs).unwrap())
            .unwrap();
        assert_eq!(
            tick(&server, now - 7, send).await.unwrap(),
            Some(Duration::from_secs(7))
        );
        assert!(fired.borrow().is_empty());
        assert!(
            tick(&server, now, async |_| Err(unavailable()))
                .await
                .is_err()
        );
        tick(&server, now + 1, send).await.unwrap();
        tick(&server, now + 5, send).await.unwrap();
        assert_eq!(
            *fired.borrow(),
            vec![
                (
                    "上课提醒 · 课程1".into(),
                    "12月28日 08:00 · 教室1".into(),
                    "timetable"
                ),
                (
                    "考试提醒 · 课程2".into(),
                    "12月28日 08:15 · 考场1".into(),
                    "exams"
                ),
            ]
        );
    }
    let server = app(dir.path());
    tick(&server, now + 35, send).await.unwrap();
    assert_eq!(fired.borrow().len(), 2);
}

#[test]
fn no_backlog_or_cross_account_reminders_and_only_the_latest_revision_is_used() {
    let db = Db::open(":memory:".as_ref()).unwrap();
    let db = db.lock();
    school(&db);
    let now = at("2026-12-28T07:45:00+08:00");
    let prefs = Preferences {
        lesson: lead(15),
        exam: None,
    };
    let count = |prefs, now| schedule::due(&db, None, prefs, now).unwrap().0.len();
    assert_eq!(count(prefs, now), 1);
    assert_eq!(count(prefs, now + 900), 0);
    let later = Preferences {
        lesson: Some(Lead {
            minutes: 15,
            since: now + 1,
        }),
        exam: None,
    };
    assert_eq!(count(later, now + 10), 0);
    let on_time = Preferences {
        lesson: lead(0),
        exam: None,
    };
    assert_eq!(count(on_time, now + 900), 1);
    assert_eq!(count(on_time, now + 960), 0);
    db::set(&db, "username", "different").unwrap();
    assert_eq!(
        count(
            Preferences {
                lesson: lead(15),
                exam: lead(30)
            },
            now
        ),
        0
    );
    db::set(&db, "username", "student").unwrap();
    db.execute("INSERT INTO timetable_revisions VALUES(2,'2026-2027-1','later','fp2','2026-12-21',2,0,0,1)",[]).unwrap();
    assert_eq!(count(prefs, now), 0);
}

#[test]
fn only_pending_exact_learning_exams_with_current_library_are_scheduled() {
    let db = Db::open(":memory:".as_ref()).unwrap();
    let db = db.lock();
    let date = "2036-10-03T08:05:00+08:00";
    let rows = json!([
        {"state":"pending","estimated":false,"at":date,"id":"task","title":"测验1"},
        {"state":"submitted","estimated":false,"at":date,"id":"done","title":"已交"},
        {"state":"unknown","estimated":false,"at":date,"id":"unknown","title":"未知"},
        {"state":"pending","estimated":true,"at":date,"id":"estimate","title":"估算"},
        {"state":"pending","estimated":false,"at":null,"id":"no-date","title":"待定"}
    ]);
    cache_tasks(&db, "active", &rows).unwrap();
    let prefs = Preferences {
        lesson: None,
        exam: lead(10),
    };
    let due = |library| {
        schedule::due(&db, library, prefs, at(date) - 600)
            .unwrap()
            .0
    };
    assert!(due(None).is_empty());
    assert!(due(Some("other")).is_empty());
    let current = due(Some("active"));
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].notice.title, "学习通测验提醒 · 测验1");
    cache_tasks(&db, "active", &json!([])).unwrap();
    assert!(due(Some("active")).is_empty());
}
