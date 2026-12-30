use super::*;
use crate::tests::{call, fixture};
use library::{Directory, Item};
use scan::Materials;
use std::time::Duration;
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
#[tokio::test]
async fn chapter_text_is_saved_only_by_explicit_export_and_not_queued_or_cached_on_disk() {
    let (tmp, app) = fixture();
    let library = prepare(&app, tmp.path());
    let store = app.learning.inner.lock().store(&app.learning);
    let control = Control::default();
    let mut dir = Directory::new(&app, &store, &control, "1-2:chapters");
    let path = vec!["章节".to_owned(), "1.1 课程简介".to_owned()];
    dir.reading("17".into(), path.clone(), "第一页\n\n第二页".to_owned());
    dir.reading("18".into(), vec!["章节".into(), "空".into()], String::new());
    assert!(dir.save().await.unwrap().is_empty());
    let listing =
        format!("/api/learning/materials?libraryId={library}&courseId=1-2&scope=chapters");
    let v = call(&app, &listing, "GET", Value::Null).await.1;
    assert_eq!(v["folders"], json!([path]));
    assert_eq!(v["files"], json!([]));
    assert_eq!(v["readings"].as_array().unwrap().len(), 1);
    assert!(!v.to_string().contains("第一页"));
    let key = &v["readings"][0]["key"];
    let mut req = json!({"key":key,"courseId":"1-2","libraryId":library});
    let answer = call(&app, "/api/learning/reading", "POST", req.clone()).await;
    assert_eq!(answer, (200, json!({"text":"第一页\n\n第二页"})));
    let download =
        json!({"itemKey":key,"libraryId":library,"courseIds":["1-2"],"scope":"chapters"});
    assert_eq!(
        call(&app, "/api/learning/download", "POST", download)
            .await
            .0,
        409
    );
    let path = tmp.path().join("示例课/章节/1.1 课程简介/1.1 课程简介.txt");
    assert!(!path.exists());
    app.learning.inner.lock().session = Some(Session::new(Default::default()).unwrap());
    for expected in [true, false] {
        let answer = call(&app, "/api/learning/reading/save", "POST", req.clone()).await;
        assert_eq!(answer, (200, json!({"ok":true,"saved":expected})));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "第一页\n\n第二页\n"
        );
    }
    req["url"] = "https://example.com".into();
    assert_eq!(
        call(&app, "/api/learning/reading/save", "POST", req.clone())
            .await
            .0,
        400
    );
    assert_eq!(
        call(&app, "/api/learning/reading", "POST", req.clone())
            .await
            .0,
        400
    );
    req.as_object_mut().unwrap().remove("url");
    req["libraryId"] = "stale".into();
    assert_eq!(
        call(&app, "/api/learning/reading", "POST", req).await.0,
        409
    );
    let saved = Library::open(&app.db, "example", tmp.path()).unwrap();
    assert!(
        saved
            .reading("1-2", key.as_str().unwrap())
            .unwrap()
            .body
            .is_empty()
    );
    assert_eq!(saved.checks["1-2:chapters"].missing, 0);
    assert_eq!(saved.checks["1-2:chapters"].readings, 1);
}

#[tokio::test]
async fn legacy_chapter_snapshots_hide_only_generated_files_and_keep_real_uploads() {
    let (tmp, app) = fixture();
    let library = prepare(&app, tmp.path());
    let mut files = vec![];
    let mut sources = serde_json::Map::new();
    let mut uploaded = String::new();
    for (id, version) in [
        ("chapter:17:0:text", crate::digest("第一段")),
        ("chapter:17:1:text", crate::digest("第二段")),
        ("chapter:17:0:real", crate::digest("附件")),
    ] {
        let path = vec![
            "章节".to_string(),
            "1.1 课程简介".into(),
            if id.contains(":1:") {
                "第2页 说明".into()
            } else {
                "第1页".into()
            },
        ];
        let item = Item::new(&course(), &path, id, "正文.txt".into(), version, None);
        let key = item.key();
        if id.ends_with(":real") {
            uploaded = key.clone();
        }
        files.push(json!({"name":item.name,"key":key,"folders":path,"state":"pending"}));
        sources.insert(key, json!(item));
    }
    let snap = json!({"checkedAt":crate::now(),"folders":[["章节","1.1 课程简介","第1页"],["章节","1.2 空"]],"files":files,"sources":sources});
    app.db
        .lock()
        .execute(
            "INSERT INTO learning_directories(library,course_id,directory) VALUES(?,?,?)",
            [&library, "1-2:chapters", &snap.to_string()],
        )
        .unwrap();
    let saved = Library::open(&app.db, "example", tmp.path()).unwrap();
    let v = saved.view("1-2", "chapters").unwrap();
    assert_eq!(v["folders"], json!([["章节", "1.1 课程简介"]]));
    assert_eq!(v["readings"].as_array().unwrap().len(), 1);
    assert_eq!(v["files"].as_array().unwrap().len(), 1);
    assert_eq!(v["files"][0]["key"], uploaded);
    assert_eq!(v["files"][0]["name"], "正文.txt");
    assert_eq!(v["files"][0]["folders"], json!(["章节", "1.1 课程简介"]));
    assert_eq!(saved.checks["1-2:chapters"].missing, 1);
    assert!(saved.find("1-2:chapters", &uploaded).is_some());
}

#[tokio::test]
async fn named_downloads_survive_reconnect_and_can_be_organized_without_overwrite() {
    let (tmp, app) = fixture();
    let id = prepare(&app, tmp.path());
    let post = |v| call(&app, "/api/learning/layout", "POST", v);
    let defaults = json!({"materials":"课件","homework":"练习","chapters":"单元"});
    assert_eq!(
        post(json!({"libraryId":id,"folders":defaults})).await.0,
        200
    );
    let session = Session::new(Default::default()).unwrap();
    let control = Control::default();
    let store = || app.learning.inner.lock().store(&app.learning);
    let mut file = item();
    file.id = "1".into();
    file.folders = vec!["作业".into()]; // The teacher's own folder is unrelated to homework.
    let (_, downloaded) = store().download(&file, &session).await.unwrap();
    let original = tmp.path().join("示例课/课件/作业/题面.txt");
    assert_eq!(downloaded.path.as_ref(), Some(&original));
    let mut homework = item();
    homework.id = "work:17:attachment".into();
    let mut chapter = item();
    chapter.folders = vec!["章节".into(), "第1节".into()];
    chapter.id = "chapter:20:1:file".into();
    let initial = store();
    for (entry, path, key) in [
        (&file, "示例课/课件/作业/题面.txt", "1-2"),
        (&homework, "示例课/练习/实验/题面.txt", "1-2:homework"),
        (&chapter, "示例课/单元/第1节/题面.txt", "1-2:chapters"),
    ] {
        let (_, result) = initial.download(entry, &session).await.unwrap();
        assert_eq!(result.path, Some(tmp.path().join(path)));
        let mut dir = Directory::new(&app, &initial, &control, key);
        let mut page = Materials::folder(entry.folders.clone());
        page.items.push(entry.clone());
        dir.add(page).await.unwrap();
        dir.save().await.unwrap();
    }
    let mut rename = json!({"libraryId":id,"courseId":"1-2","name":"计算机",
        "folders":{"materials":"","homework":"任务","chapters":""}});
    assert_eq!(post(rename.clone()).await.1["moved"], 0);
    assert!(original.is_file());
    assert!(!store().download(&file, &session).await.unwrap().0);
    assert!(!tmp.path().join("计算机").exists());
    let reopened = Library::open(&app.db, "example", tmp.path()).unwrap();
    assert_eq!(
        reopened.preferences["layout"]["courses"]["1-2"]["name"],
        "计算机"
    );
    assert_eq!(reopened.preferences["layout"]["folders"], defaults);
    assert_eq!(
        Library::open(&app.db, "other", tmp.path())
            .unwrap()
            .preferences
            .get("layout"),
        None
    );
    app.learning.inner.lock().library = Some(reopened);
    let target = tmp.path().join("计算机/课件/作业/题面.txt");
    std::fs::create_dir_all(target.parent().unwrap()).unwrap();
    std::fs::write(&target, "用户文件").unwrap();
    let edited = tmp.path().join("示例课/单元/第1节/题面.txt");
    std::fs::write(&edited, "已修改的附件").unwrap();
    rename["organize"] = true.into();
    let (code, report) = post(rename.clone()).await;
    assert_eq!(code, 200);
    assert_eq!(report, json!({"ok":true,"moved":1,"skipped":2}));
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "用户文件");
    assert!(original.is_file());
    assert_eq!(std::fs::read_to_string(edited).unwrap(), "已修改的附件");
    let next = tmp.path().join("计算机/任务/实验/题面.txt");
    assert!(!tmp.path().join("示例课/练习/实验/题面.txt").exists());
    assert_eq!(store().inspect(&homework).await.unwrap().path, Some(next));
    assert!(!store().download(&homework, &session).await.unwrap().0);
    assert_eq!(post(rename).await.1["moved"], 0);
}

#[tokio::test]
async fn reject_unsafe_or_conflicting_names_and_stale_layout_requests() {
    let (tmp, app) = fixture();
    let id = prepare(&app, tmp.path());
    let post = |v| call(&app, "/api/learning/layout", "POST", v);
    let names = json!({"materials":"课件","homework":"练习","chapters":"单元"});
    for name in [
        "../外部",
        "..",
        "ab/c",
        "工作\\区",
        "con",
        ".",
        "a:drive",
        "\u{001b}",
        "AB.",
        "   ",
    ] {
        let req = json!({"libraryId":id,"courseId":"1-2","name":name,"folders":names});
        assert_eq!(post(req).await.0, 400);
        let mut folders = names.clone();
        folders["materials"] = name.into();
        assert_eq!(post(json!({"libraryId":id,"folders":folders})).await.0, 400);
    }
    for (input, status) in [
        (json!({"libraryId":"stale","folders":names}), 409),
        (
            json!({"libraryId":id,"courseId":"invalid","folders":names}),
            409,
        ),
        (json!({"libraryId":id,"root":"/etc","folders":names}), 400),
        (
            json!({"libraryId":id,"folders":{"materials":"FILE","chapters":"file","homework":""}}),
            400,
        ),
        (
            json!({"libraryId":id,"folders":{"materials":"作业","chapters":"","homework":""}}),
            400,
        ),
    ] {
        assert_eq!(post(input).await.0, status);
    }
    app.learning
        .inner
        .lock()
        .labels
        .push(json!({"id":"3-4","name":"另一个班"}));
    assert_eq!(
        post(json!({"libraryId":id,"courseId":"1-2","name":"另一个班","folders":names}))
            .await
            .0,
        400
    );
    let _busy = app.learning.begin().unwrap();
    assert_eq!(post(json!({"libraryId":id,"folders":names})).await.0, 409);
    let prefs = Library::open(&app.db, "example", tmp.path())
        .unwrap()
        .preferences;
    assert_eq!(prefs.get("layout"), None);
}
