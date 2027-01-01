use super::*;
use crate::{
    json,
    tests::{call, fixture},
};
use bjut_sdk::transport::Fixture;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering::SeqCst},
};

#[test]
fn binary_files_are_not_rendered_or_cached() {
    let res = file_response("作业 1.pdf", vec![0, 255, 42]);
    assert_eq!(
        res.headers()[header::CONTENT_TYPE],
        "application/octet-stream"
    );
    assert_eq!(res.headers()[header::CACHE_CONTROL], "private, no-store");
    assert_eq!(res.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert!(
        res.headers()[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .ends_with("%E4%BD%9C%E4%B8%9A%201.pdf")
    );
}

#[tokio::test]
async fn only_valid_scoped_references_can_reach_the_mail_service() {
    let (_dir, app) = fixture();
    let mut input = json!({"mailboxId":"box","messageId":"sample","scope":"0".repeat(64),"attachmentId":"a".repeat(64)});
    for (key, value) in [
        ("url", json!("https://example.invalid")),
        ("folder", json!("draft")),
        ("start", json!(0)),
        ("part", json!(1)),
        ("scope", json!("")),
        ("attachmentId", json!("3")),
    ] {
        let saved = input.clone();
        input[key] = value;
        let (_, err) = call(&app, "/api/mail/attachment", "POST", input).await;
        assert_eq!(err["code"], "INVALID_REQUEST");
        input = saved;
    }
}

fn coremail(app: &App, count: Arc<AtomicUsize>) -> Fixture {
    use axum::http::Response as Wire;
    let server = Arc::downgrade(app);
    Fixture::new(move |req| {
        let url = req.url();
        let arg = |key: &str| {
            url.query_pairs()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default()
        };
        let redirect = |location: &str| {
            Ok(Wire::builder()
                .status(302)
                .header("location", location)
                .body(vec![])
                .unwrap())
        };
        match (url.host_str().unwrap(), url.path(), req.method().as_str()) {
            ("my.bjut.edu.cn", "/common/actionCasLogin", "GET") if !arg("ticket").is_empty() => {
                redirect("/page/site/index")
            }
            ("my.bjut.edu.cn", "/common/actionCasLogin", "GET") => {
                let destination = url::Url::parse_with_params(
                    "https://cas.bjut.edu.cn/login",
                    [("service", url.as_str())],
                )?;
                redirect(destination.as_str())
            }
            ("cas.bjut.edu.cn", "/login", "GET") => {
                redirect("https://my.bjut.edu.cn/common/actionCasLogin?ticket=fixture")
            }
            ("my.bjut.edu.cn", "/site/sel_bind_mailbox_list", "GET") => Fixture::html(
                r#"{"e":0,"d":[{"id":"box","email":"student@example.invalid","total":0,"loginurl":"https://mail.bjut.edu.cn/coremail/main.jsp?sid=fixture"}]}"#,
            ),
            ("mail.bjut.edu.cn", "/coremail/s/json", "POST") => {
                let body: crate::Value =
                    serde_json::from_slice(req.body().unwrap().as_bytes().unwrap())?;
                match arg("func").as_str() {
                    "mbox:listMessages" if body["fid"] == 1 && body["start"] == 20 => {
                        Fixture::html(
                            r#"{"code":"S_OK","total":21,"var":[{"id":"old","receivedDate":"2026-12-18 10:00:00","flags":{"read":true}}]}"#,
                        )
                    }
                    "mbox:listMessages" => Fixture::html(r#"{"code":"S_OK","total":0,"var":[]}"#),
                    "mbox:readMessage" => {
                        assert_eq!(body["id"], "old");
                        assert_eq!(body["markRead"], false);
                        Fixture::html(
                            r#"{"code":"S_OK","var":{"attachments":[{"id":2,"filename":"资料.pdf","size":4},{"id":3,"filename":"资料.pdf","size":4}]}}"#,
                        )
                    }
                    _ => panic!("unexpected mailbox operation"),
                }
            }
            ("mail.bjut.edu.cn", "/coremail/s/json", "GET") => {
                assert_eq!(arg("func"), "mbox:getMessageData");
                assert_eq!(arg("mid"), "old");
                assert_eq!(arg("part"), "3");
                if count.fetch_add(1, SeqCst) == 1 {
                    server
                        .upgrade()
                        .unwrap()
                        .db
                        .set("my_username", "another")
                        .unwrap();
                }
                Ok(Wire::builder()
                    .header(header::CONTENT_TYPE, "application/pdf")
                    .body(vec![0, 1, 255, 42])
                    .unwrap())
            }
            _ => panic!("unexpected service"),
        }
    })
}

// Exercise the actual router, SDK binding and binary response together.
// No network, user profile or native vault is used by this fixture.
#[tokio::test]
async fn history_download_revalidates_folder_part_and_account_before_returning_bytes() {
    use bjut_sdk::{BjutClient, Config, Credentials};
    use std::time::Instant;
    let (_dir, app) = fixture();
    app.db.set("my_username", "demo").unwrap();
    let files = Arc::new(AtomicUsize::new(0));
    let provider = coremail(&app, files.clone());
    let client = BjutClient::new(Config::default())
        .unwrap()
        .with_fixture(provider);
    let session = client
        .my()
        .login(Credentials::new("demo", "synthetic"))
        .await
        .unwrap();
    let account = app.campus.account(&app, Service::My).unwrap();
    *account.portal.lock().await = Some((Instant::now(), session));
    let (code, inbox) = call(&app, "/api/mail", "POST", json!({})).await;
    assert_eq!(code, 200);
    let scope = &inbox["mailboxes"][0]["contactBook"]["scope"];
    let mut request = json!({"mailboxId":"box","messageId":"old","start":20});
    let (code, message) = call(&app, "/api/mail/message", "POST", request.clone()).await;
    assert_eq!(code, 200);
    assert_eq!(message["attachmentCount"], 2);
    assert_eq!(message["attachments"][1]["name"], "资料.pdf");
    assert_ne!(
        message["attachments"][0]["id"],
        message["attachments"][1]["id"]
    );
    assert!(!message.to_string().contains("fixture"));
    request["scope"] = scope.clone();
    request["attachmentId"] = message["attachments"][1]["id"].clone();
    let path = "/api/mail/attachment";
    for (key, value) in [
        ("scope", json!("0".repeat(64))),
        ("start", json!(40)),
        ("folder", json!("sent")),
        ("attachmentId", json!("1".repeat(64))),
    ] {
        let mut invalid = request.clone();
        invalid[key] = value;
        let (code, _) = call(&app, path, "POST", invalid).await;
        assert!((400..500).contains(&code));
    }
    assert_eq!(files.load(SeqCst), 0);
    let response = crate::tests::raw_call(&app, path, "POST", request.clone()).await;
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/octet-stream"
    );
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    assert_eq!(
        axum::body::to_bytes(response.into_body(), 16)
            .await
            .unwrap()
            .as_ref(),
        [0, 1, 255, 42]
    );
    let (code, err) = call(&app, path, "POST", request).await;
    assert_ne!(code, 200);
    assert_eq!(err["code"], "MISSING_CREDENTIALS");
    assert_eq!(files.load(SeqCst), 2);
}
