use super::*;
use crate::tests::{call, fixture};
use library::{Directory, Item};
use scan::Materials;
use url::Url;
pub fn course() -> Course {
    Course {
        id: "1-2".into(),
        class_id: "2".into(),
        course_id: "1".into(),
        cpi: "3".into(),
        name: "示例课".into(),
        url: Url::parse("https://mooc1.chaoxing.com/stu").unwrap(),
    }
}
pub fn item() -> Item {
    let mut item = Item::new(
        &course(),
        &["作业".into(), "实验".into()],
        "test",
        "题面.txt".into(),
        "v1",
        Some(Url::parse("https://mooc1.chaoxing.com/file?signed=secret").unwrap()),
    );
    item.text = Some("test material\n".into());
    item
}
pub fn page(html: &str) -> session::Page {
    session::Page {
        url: course().url,
        html: html.to_string(),
    }
}
fn prepare(app: &App, root: &std::path::Path) -> String {
    let mut inner = app.learning.inner.lock();
    inner.root = root.into();
    inner.account = "example".into();
    inner.courses = vec![course()];
    inner.labels = vec![json!({"id":"1-2","name":"示例课"})];
    let library = Library::open(&app.db, &inner.account, root).unwrap();
    let id = library.id.clone();
    inner.library = Some(library);
    id
}
#[tokio::test]
async fn empty_selection_and_concurrency_survive_restart() {
    let (tmp, app) = fixture();
    let id = prepare(&app, tmp.path());
    for (scope, n, code) in [
        ("materials", 0, 400),
        ("all", 7, 200),
        ("other", 2, 400),
        ("all", 6, 200),
    ] {
        assert_eq!(
            call(
                &app,
                "/api/learning/preferences",
                "POST",
                json!({"libraryId":id,"scope":scope,"concurrency":n})
            )
            .await
            .0,
            code
        )
    }
    for (ids, status) in [
        (json!(["unknown"]), 409),
        (json!(["1-2", "1-2"]), 200),
        (json!([]), 200),
    ] {
        assert_eq!(
            call(
                &app,
                "/api/learning/selection",
                "POST",
                json!({"libraryId":id,"courseIds":ids})
            )
            .await
            .0,
            status
        )
    }
    for update in [
        json!({"libraryId":id,"scope":"homework"}),
        json!({"libraryId":id,"concurrency":"auto"}),
        json!({"libraryId":id,"scope":"all"}),
        json!({"libraryId":id,"concurrency":6}),
    ] {
        assert_eq!(
            call(&app, "/api/learning/preferences", "POST", update)
                .await
                .0,
            200
        );
    }
    let saved = Library::open(&app.db, "example", tmp.path()).unwrap();
    assert_eq!(saved.selected, Some(vec![]));
    assert_eq!(saved.preferences, json!({"scope":"all","concurrency":6}));
    let other = Library::open(&app.db, "different", tmp.path()).unwrap();
    assert!(other.selected.is_none());
    assert_eq!(other.preferences["concurrency"], "auto");
    let elsewhere = Library::open(&app.db, "example", &tmp.path().join("another")).unwrap();
    assert_ne!(elsewhere.id, saved.id);
    assert_eq!(elsewhere.preferences, saved.preferences);
}
#[tokio::test]
async fn saved_directories_exclude_urls_text_and_partial_scans() {
    let (tmp, app) = fixture();
    let id = prepare(&app, tmp.path());
    let store = app.learning.inner.lock().store(&app.learning);
    let control = Control::default();
    let mut dir = Directory::new(&app, &store, &control, "1-2:homework");
    let example = item();
    let key = example.key();
    let mut page = Materials::folder(example.folders.clone());
    page.items = vec![example.clone(), example];
    page.unavailable.push("禁止下载".into());
    dir.add(page).await.unwrap();
    assert_eq!(dir.save().await.unwrap().len(), 1);
    let raw: String = app
        .db
        .lock()
        .query_row(
            "SELECT directory FROM learning_directories WHERE course_id='1-2:homework'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!raw.contains("signed"));
    assert!(!raw.contains("secret"));
    assert!(!raw.contains("test material"));
    let mut incomplete = Directory::new(&app, &store, &control, "1-2:homework");
    incomplete.add(Materials::default()).await.unwrap();
    control.stop.cancel();
    assert!(incomplete.save().await.is_err());
    let path = format!("/api/learning/materials?libraryId={id}&courseId=1-2&scope=all");
    let result = call(&app, &path, "GET", Value::Null).await.1;
    assert_eq!(result["files"].as_array().unwrap().len(), 2);
    assert!(result.get("sources").is_none());
    let mut action =
        json!({"key":key,"courseId":"1-2","action":"mark","libraryId":id,"path":"untrusted"});
    assert_eq!(
        call(&app, "/api/learning/materials", "POST", action.clone())
            .await
            .0,
        400
    );
    action.as_object_mut().unwrap().remove("path");
    assert_eq!(
        call(&app, "/api/learning/materials", "POST", action.clone())
            .await
            .0,
        200
    );
    assert_eq!(
        call(&app, &path, "GET", Value::Null).await.1["files"][1]["state"],
        "marked"
    );
    action["action"] = "reset".into();
    assert_eq!(
        call(&app, "/api/learning/materials", "POST", action)
            .await
            .0,
        200
    );
    assert_eq!(
        call(&app, &path, "GET", Value::Null).await.1["files"][1]["state"],
        "pending"
    );
    for (scope, lib) in [("materials", &id), ("homework", &"stale".to_string())] {
        let payload = json!({"courseIds":["1-2"],"scope":scope,"itemKeys":[key],"libraryId":lib});
        assert_eq!(
            call(&app, "/api/learning/download", "POST", payload)
                .await
                .0,
            409
        )
    }
}
#[tokio::test]
async fn control_pauses_after_work_and_cancels_waiters() {
    let c = Arc::new(Control::default());
    let (tx, rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn({
        let c = c.clone();
        async move {
            c.run(async {
                rx.await.unwrap();
                Ok(())
            })
            .await
        }
    });
    tokio::task::yield_now().await;
    c.pause(true);
    assert_eq!(c.state(), "pausing");
    tx.send(()).unwrap();
    task.await.unwrap().unwrap();
    assert_eq!(c.state(), "paused");
    assert!(
        tokio::time::timeout(Duration::from_millis(10), c.checkpoint())
            .await
            .is_err()
    );
    c.pause(false);
    c.checkpoint().await.unwrap();
    c.pause(true);
    c.stop.cancel();
    assert!(c.checkpoint().await.is_err());
}
#[test]
fn scope_combinations_match_the_browser() {
    let mut seen = HashSet::new();
    for scope in [
        "none",
        "materials",
        "homework",
        "chapters",
        "both",
        "materials-chapters",
        "homework-chapters",
        "all",
    ] {
        assert!(seen.insert(kinds(scope).unwrap()));
    }
    assert_eq!(seen.len(), 8);
    assert_eq!(directory("abc", "materials"), "abc");
    assert_eq!(directory("abc", "chapters"), "abc:chapters")
}
