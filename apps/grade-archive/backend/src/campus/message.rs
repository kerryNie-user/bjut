use crate::{Result, Value, json};
use axum::{
    Json, Router,
    routing::{get, post as handle_post},
};
use bjut_sdk::my::mail::{Mailbox, PAGE_SIZE};
use std::sync::Arc;
use url::Url;
#[tokio::test]
async fn older_inbox_forwards_the_offset_and_preserves_unread_without_reading_bodies() {
    let router = Router::new().route(
        "/coremail/s/json",
        handle_post(|Json(v): Json<Value>| async move {
            assert_eq!(v["fid"], 1);
            assert_eq!(v["start"], 40);
            assert_eq!(v["limit"], PAGE_SIZE);
            assert_eq!(v["desc"], true);
            assert!(v.get("markRead").is_none());
            Json(json!({"code":"S_OK","total":41,"var":[{
                "id":"old","receivedDate":"2026-01-23 01:02:03",
                "from":"老师 <a@test.invalid>","subject":"Re: 课程报告","flags":{"read":false},
                "header":{"Bcc":"private"},"sid":"private"
            }]}))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!(
        "http://{}/coremail/main.jsp?sid=fixture",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let page = json!(Mailbox::loopback(url).unwrap().inbox(40).await.unwrap());
    server.abort();
    assert_eq!(page["total"], 41);
    assert_eq!(page["messages"][0]["pageStart"], 40);
    assert_eq!(page["messages"][0]["unread"], true);
    assert!(!page.to_string().contains("private"));
}

#[tokio::test]
async fn sent_folder_only_returns_public_recipient_headers() {
    let router=Router::new().route("/coremail/s/json",handle_post(|Json(v):Json<Value>|async move{
            assert_eq!(v["fid"],3);
            assert_eq!(v["limit"],20);
            Json(json!({"code":"S_OK","total":1,"var":[{"id":"one","sentDate":"2026-12-01 12:05:10",
                "flags":{"read":false},"subject":"sent","to":"a@test.invalid",
                "cc":[{"email":"b@test.invalid"}],"header":{"Reply-To":"c@test.invalid","Bcc":"private"},
                "bcc":["private"],"sid":"private"}]}))
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!(
        "http://{}/coremail/main.jsp?sid=test",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let data = json!(Mailbox::loopback(url).unwrap().sent(0).await.unwrap());
    server.abort();
    let msg = &data["messages"][0];
    assert_eq!(msg["to"], json!(["a@test.invalid"]));
    assert_eq!(msg["cc"], json!(["b@test.invalid"]));
    assert_eq!(msg["replyTo"], json!(["c@test.invalid"]));
    assert_eq!(msg["unread"], false);
    assert_eq!(msg["receivedAt"], "2026-12-01T12:05:10+08:00");
    assert!(!data.to_string().contains("private"));
}

async fn mock_read(unread: bool, good_body: bool, good_ack: bool) -> (Result<Value>, Vec<bool>) {
    let log = Arc::new(parking_lot::Mutex::new(Vec::new()));
    let calls = log.clone();
    let router = Router::new().route(
        "/coremail/s/json",
        handle_post(move |Json(v): Json<Value>| {
            if v.get("fid").is_some() {
                return std::future::ready(Json(json!({"code":"S_OK","total":1,"var":[{
                    "id":"demo","receivedDate":"2026-01-01 00:00:00","flags":{"read":false}
                }]})));
            }
            let flag = v["markRead"].as_bool().unwrap();
            calls.lock().push(flag);
            std::future::ready({
                let code = if flag && !good_ack { "DENIED" } else { "S_OK" };
                Json(json!({"code":code,"var":{"text":{"id":1,"contentType":"text/plain"}}}))
            })
        })
        .merge(get(move || async move {
            if good_body {
                ([("content-type", "text/plain; charset=utf-8")], "通知正文")
            } else {
                ([("content-type", "text/html")], "登录页面")
            }
        })),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let link = Url::parse(&format!(
        "http://{}/coremail/main.jsp?sid=fixture",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let mailbox = Mailbox::loopback(link).unwrap();
    let page = mailbox.inbox(0).await.unwrap();
    assert!(mailbox.read(&page, "outside", true).await.is_err());
    let result = mailbox
        .read(&page, "demo", unread)
        .await
        .map(|v| json!(v))
        .map_err(Into::into);
    server.abort();
    (result, log.lock().clone())
}
#[tokio::test]
async fn marks_only_successfully_read_messages() {
    let (reply, calls) = mock_read(true, true, true).await;
    assert_eq!(calls, [false, true]);
    assert_eq!(reply.unwrap(), json!({"text":"通知正文","readSynced":true}));
    let (reply, calls) = mock_read(true, false, true).await;
    assert_eq!(calls, [false]);
    assert!(reply.is_err());
    let (reply, calls) = mock_read(false, true, true).await;
    assert_eq!(calls, [false]);
    assert_eq!(reply.unwrap(), json!({"text":"通知正文"}));
    let (reply, calls) = mock_read(true, true, false).await;
    assert_eq!(calls, [false, true]);
    assert_eq!(reply.unwrap()["readSynced"], false);
}
