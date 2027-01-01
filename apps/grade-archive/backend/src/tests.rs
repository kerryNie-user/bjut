use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request as Http,
};
use tower::ServiceExt;
pub fn fixture() -> (tempfile::TempDir, App) {
    let root = tempfile::tempdir().unwrap();
    let mut app = Server::open(root.path().join("grades.sqlite"), root.path().to_owned()).unwrap();
    Arc::get_mut(&mut app).unwrap().domain = root.path().join("domain");
    (root, app)
}
pub async fn raw_call(
    app: &App,
    path: &str,
    method: &str,
    payload: Value,
) -> axum::response::Response {
    let request = Http::builder()
        .uri(path)
        .method(method)
        .header("host", "127.0.0.1:4319")
        .header("origin", "http://127.0.0.1:4319")
        .header("x-csrf-token", &app.csrf)
        .header("content-type", "application/json")
        .body(if method == "GET" {
            Body::empty()
        } else {
            Body::from(payload.to_string())
        })
        .unwrap();
    router(app.clone(), None).oneshot(request).await.unwrap()
}
pub async fn call(app: &App, path: &str, method: &str, payload: Value) -> (u16, Value) {
    let response = raw_call(app, path, method, payload).await;
    let code = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (
        code,
        if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).expect("API returns JSON")
        },
    )
}
#[tokio::test]
async fn host_and_write_tokens() {
    let (_root, app) = fixture();
    for (host, origin, token, code) in [
        (
            "foreign.invalid",
            "http://bjut.com",
            app.csrf.as_str(),
            "FORBIDDEN_HOST",
        ),
        (
            "bjut.com",
            "http://foreign.invalid",
            app.csrf.as_str(),
            "FORBIDDEN_ORIGIN",
        ),
        ("bjut.com", "http://bjut.com", "wrong", "INVALID_CSRF"),
    ] {
        let request = Http::builder()
            .uri("/api/settings/weighted-only")
            .method("PATCH")
            .header("host", host)
            .header("origin", origin)
            .header("x-csrf-token", token)
            .body(Body::from(r#"{"weightedOnly":true}"#))
            .unwrap();
        let r = router(app.clone(), None).oneshot(request).await.unwrap();
        assert_eq!(r.status(), 403);
        let data: Value =
            serde_json::from_slice(&to_bytes(r.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(data["code"], code);
    }
    assert_eq!(app.db.get("weighted_only").unwrap(), None);
}
#[tokio::test]
async fn custom_domain_and_spa_fallback_are_local() {
    let (root, app) = fixture();
    std::fs::write(&app.domain, "grades.local\n").unwrap();
    let dir = root.path().join("dist");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("index.html"), "home").unwrap();
    for (host, path, status) in [
        ("grades.local", "/timetable", 200),
        ("grades.local", "/api/unknown", 404),
        ("bjut.com", "/api/health", 403),
        ("localhost:4319", "/api/health", 200),
    ] {
        let req = Http::builder()
            .uri(path)
            .header("host", host)
            .body(Body::empty())
            .unwrap();
        let reply = router(app.clone(), Some(dir.clone()))
            .oneshot(req)
            .await
            .unwrap();
        assert_eq!(reply.status(), status);
        if path == "/timetable" {
            assert_eq!(to_bytes(reply.into_body(), 20).await.unwrap(), "home")
        }
    }
}
#[tokio::test]
async fn grade_trial_persists_blank_zero_and_per_account_drafts() {
    let (root, app) = fixture();
    let owner = digest("demo");
    app.db.set("username", "demo").unwrap();
    let draft = json!({"scores":{"a":0,"b":null,"plan-x":88.5},"plans":[{"id":"plan-x","termCode":"2026-2027-2","credits":2.5,"name":"课堂"}]});
    for (user, d, status) in [
        ("stale", draft.clone(), 400),
        (owner.as_str(), json!({"scores":{"x":101},"plans":[]}), 400),
        (owner.as_str(), draft.clone(), 204),
    ] {
        assert_eq!(
            call(
                &app,
                "/api/grade-trial",
                "PUT",
                json!({"owner":user,"draft":d})
            )
            .await
            .0,
            status
        )
    }
    drop(app);
    let app = Server::open(root.path().join("grades.sqlite"), root.path().to_owned()).unwrap();
    let saved = call(&app, "/api/grade-trial", "GET", Value::Null).await.1;
    assert_eq!(saved["draft"]["scores"]["a"].as_f64(), Some(0.));
    assert!(saved["draft"]["scores"]["b"].is_null());
    assert_eq!(saved["draft"]["plans"][0]["credits"], 2.5);
    assert!(grades::list(&app.db.lock()).unwrap().is_empty());
    app.db.set("username", "other").unwrap();
    assert_eq!(
        call(&app, "/api/grade-trial", "GET", Value::Null).await.1["draft"]["scores"],
        json!({})
    );
}
#[tokio::test]
async fn rejected_requests_leave_no_writes() {
    let (_root, app) = fixture();
    for (path, method, payload) in [
        (
            "/api/settings/sync",
            "PATCH",
            json!({"syncTime":"27:57","baseUrl":"https://example.org/"}),
        ),
        (
            "/api/settings/sync",
            "PATCH",
            json!({"syncTime":"07:00","baseUrl":"http://example.org/"}),
        ),
        ("/api/setup", "POST", json!({"username":"","password":"x"})),
        (
            "/api/settings/local-domain",
            "PATCH",
            json!({"localDomain":"127.0.0.1"}),
        ),
        (
            "/api/settings/weighted-only",
            "PATCH",
            json!({"weightedOnly":1}),
        ),
        ("/api/learning/settings", "POST", json!({"root":"relative"})),
        (
            "/api/network/billing",
            "POST",
            json!({"refresh":"not-a-boolean"}),
        ),
        (
            "/api/mail/message",
            "POST",
            json!({"mailboxId":"x","messageId":"z","link":"https://example.org"}),
        ),
        ("/api/timetable?term=2026-2028-2", "GET", Value::Null),
        ("/api/exams?term=2026-2027-3", "GET", Value::Null),
    ] {
        assert_eq!(call(&app, path, method, payload).await.0, 400, "{path}")
    }
    assert_eq!(app.db.get("sync_time").unwrap(), None);
    assert_eq!(app.db.get("local_domain").unwrap(), None);
    assert_eq!(app.db.get("username").unwrap(), None);
}

#[tokio::test]
async fn malformed_query_uses_the_json_error_contract() {
    let (_root, app) = fixture();
    for path in [
        "/api/timetable?unexpected=private",
        "/api/exams?term=x&term=private",
    ] {
        let (code, payload) = call(&app, path, "GET", Value::Null).await;
        assert_eq!(code, 400);
        assert_eq!(payload["code"], "INVALID_REQUEST");
        assert!(!payload.to_string().contains("private"));
    }
}

#[tokio::test]
async fn a_slow_school_handshake_does_not_block_navigation_or_saving_settings() {
    use tokio::time::{Duration, timeout};
    let (_dir, app) = fixture();
    // Hold a local connection before the TLS handshake. No credentials leave
    // the process, and the server cannot reply until the assertions finish.
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = format!("https://{}/", listener.local_addr().unwrap());
    app.db.set("base_url", &base).unwrap();
    let setup = tokio::spawn({
        let app = app.clone();
        async move {
            call(
                &app,
                "/api/setup",
                "POST",
                json!({"username":"test","password":"test"}),
            )
            .await
        }
    });
    let (socket, _) = timeout(Duration::from_secs(4), listener.accept())
        .await
        .unwrap()
        .unwrap();
    assert!(app.academics.busy());
    let (view, save) = timeout(Duration::from_secs(1), async {
        tokio::join!(
            call(&app, "/api/settings", "GET", Value::Null),
            call(
                &app,
                "/api/settings/sync",
                "PATCH",
                json!({"baseUrl":base,"syncTime":"07:35"})
            )
        )
    })
    .await
    .expect("settings blocked by the upstream handshake");
    assert_eq!(view.0, 200);
    assert_eq!(save.0, 204);
    assert_eq!(app.db.setting("sync_time", "").unwrap(), "07:35");
    assert!(!setup.is_finished());
    drop(socket);
    assert_ne!(setup.await.unwrap().0, 204);
    assert!(app.db.username().unwrap().is_empty());
}
