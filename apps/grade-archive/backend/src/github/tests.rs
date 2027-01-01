use super::*;
use crate::tests::{call, fixture};
use axum::{http::StatusCode, routing::put};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

fn input() -> Value {
    json!({"id":uuid::Uuid::new_v4().to_string(),"title":"增加自习室收藏", "body":"按楼栋收藏", "confirm":true})
}

#[tokio::test]
async fn no_link_drafts_remain_local_until_confirmed_and_can_be_discarded() {
    let (_dir, app) = fixture();
    let v = input();
    for _ in 0..2 {
        let (status, out) = call(&app, "/api/github/wish", "POST", v.clone()).await;
        assert_eq!(status, 200);
        assert_eq!(out["pending"].as_array().unwrap().len(), 1);
        assert_eq!(out["pending"][0]["draft"], 1);
    }
    let user = owner(&app).unwrap();
    assert!(claim(&app, &user, 0, None, true, now()).unwrap().is_empty());
    let mut wrong = v.clone();
    wrong["title"] = "换内容".into();
    assert_eq!(call(&app, "/api/github/wish", "POST", wrong).await.0, 409);
    assert_eq!(
        call(&app, "/api/github/star", "POST", json!({})).await.0,
        400
    );
    assert_eq!(
        call(&app, "/api/github/discard", "POST", v).await.1["pending"],
        json!([])
    );
}

#[tokio::test]
async fn account_bound_deadline_survives_restart_and_never_uses_the_new_identity() {
    let (dir, app) = fixture();
    let user = owner(&app).unwrap();
    let id = enqueue(&app, &user, 12, &input(), 100).unwrap();
    assert_eq!(claim(&app, &user, 12, None, false, 100).unwrap().len(), 1);
    drop(app);
    let app = crate::Server::open(dir.path().join("grades.sqlite"), dir.path().into()).unwrap();
    assert!(
        claim(&app, &user, 12, None, false, 100 + 43199)
            .unwrap()
            .is_empty()
    );
    assert!(
        claim(&app, &user, 13, None, true, 100 + 43200)
            .unwrap()
            .is_empty()
    );
    assert!(
        claim(&app, "other", 12, None, true, 100 + 43200)
            .unwrap()
            .is_empty()
    );
    let due = claim(&app, &user, 12, None, false, 100 + 43200).unwrap();
    assert_eq!(due[0].id, id);
    assert!(
        claim(&app, &user, 12, None, false, 100 + 43200)
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn lost_issue_reply_is_reconciled_and_only_an_explicit_star_writes() {
    let (_dir, app) = fixture();
    let user = owner(&app).unwrap();
    app.db
        .lock()
        .execute(
            "INSERT INTO github_links(owner,github_id,login) VALUES(?,12,'reader')",
            [&user],
        )
        .unwrap();
    let link = linked(&app, &user).unwrap().unwrap();
    let notes = Arc::new(MutexText::default());
    let writes = Arc::new(AtomicUsize::new(0));
    let stars = Arc::new(AtomicUsize::new(0));
    let mock =
        Router::new()
            .route(
                "/user",
                get(|| async { Json(json!({"login":"reader","id":12})) }),
            )
            .route(
                "/user/starred/kerryNie-user/bjut",
                put({
                    let stars = stars.clone();
                    move || async move {
                        stars.fetch_add(1, Ordering::Relaxed);
                        StatusCode::NO_CONTENT
                    }
                })
                .get(|| async { StatusCode::NOT_FOUND }),
            )
            .route(
                "/repos/kerryNie-user/bjut/issues",
                post({
                    let notes = notes.clone();
                    let writes = writes.clone();
                    move |Json(v): Json<Value>| async move {
                        writes.fetch_add(1, Ordering::Relaxed);
                        *notes.lock() = v["body"].as_str().unwrap().to_owned();
                        StatusCode::BAD_GATEWAY
                    }
                })
                .get({
                    let notes = notes.clone();
                    move || async move {
                        Json(json!([{"number":27,"user":{"id":12},"body":*notes.lock()}]))
                    }
                }),
            );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let cli = Client::local(&format!("http://{}", listener.local_addr().unwrap()));
    let handle = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let t = now();
    enqueue(&app, &user, link.id, &input(), t).unwrap();
    let batch = claim(&app, &user, 12, None, false, t).unwrap();
    assert!(send(&app, &user, &link, &cli, batch).await.is_err());
    assert_eq!(
        snapshot(&app, &user).unwrap().0["pending"][0]["retryAt"],
        t + 43200
    );
    let batch = claim(&app, &user, 12, None, false, t + 43200).unwrap();
    send(&app, &user, &link, &cli, batch).await.unwrap();
    assert_eq!(writes.load(Ordering::Relaxed), 1);
    let status = snapshot(&app, &user).unwrap().0;
    assert_eq!(status["pending"], json!([]));
    assert_eq!(status["latest"], 27);
    assert_eq!(stars.load(Ordering::Relaxed), 0);
    let other = Link {
        id: 99,
        login: "x".into(),
        key: None,
        starred: false,
    };
    assert!(add_star(&app, &user, &other, &cli).await.is_err());
    assert!(!cli.starred().await.unwrap());
    add_star(&app, &user, &link, &cli).await.unwrap();
    assert_eq!(stars.load(Ordering::Relaxed), 1);
    assert_eq!(snapshot(&app, &user).unwrap().0["starred"], true);
    handle.abort();
}
type MutexText = parking_lot::Mutex<String>;
