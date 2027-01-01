use super::*;
use axum::{Router, body::Bytes, extract::Query, http::Uri, routing::post};
use std::{collections::HashMap, sync::Arc};

fn letter() -> Value {
    json!({"mailboxId":"box","sender":"sender@test.invalid","to":["a+label@test.invalid"],
        "cc":["cc@test.invalid"],"bcc":["bcc@test.invalid"],
        "subject":"问候","text":"第一行\n<正文>","requestId":"ab01".repeat(8)})
}
fn draft(v: Value) -> Result<Draft> {
    let d: Draft = serde_json::from_value(v).map_err(|_| Error::invalid("bad"))?;
    d.validate()?;
    Ok(d)
}

#[test]
fn checks_all_recipients_and_limits_before_contacting_provider() {
    draft(letter()).unwrap();
    for (field, x) in [
        ("requestId", json!("1")),
        ("sender", json!("someone")),
        ("to", json!([])),
        ("to", json!(["a@-bad.test"])),
        ("bcc", json!(["CC@test.invalid"])),
        ("cc", json!(["good@test.invalid\r\nBcc:other@test.invalid"])),
        ("replyToId", json!("\n")),
        ("subject", json!("邮件\nCc: x")),
        ("text", json!(" ")),
        ("from", json!("spoof@test.invalid")),
        ("subject", json!("字".repeat(201))),
        (
            "to",
            json!(
                (0..51)
                    .map(|n| format!("user{n}@test.invalid"))
                    .collect::<Vec<_>>()
            ),
        ),
    ] {
        let mut item = letter();
        item[field] = x;
        assert!(draft(item).is_err(), "{field}");
    }
    let mut data = letter();
    for attachments in [
        json!([{"name":"../x","data":"Zm9v"}]),
        json!([{"name":"x","data":"?"}]),
        json!([{"name":"空文件","data":""}]),
        json!(vec![json!({"name":"x","data":"eA=="}); 11]),
        json!([{"name":"x","data":"AQID".repeat(3_495_254)}]),
    ] {
        data["attachments"] = attachments;
        assert!(draft(data).unwrap().take_files().is_err());
        data = letter();
    }
}

#[test]
fn replies_are_scoped_to_the_selected_inbox() {
    let view = json!({"mailboxes":[{"id":"box","address":"sender@test.invalid","inbox":{"messages":[{"id":"mine"}]}},
        {"id":"other","address":"other@test.invalid","inbox":{"messages":[{"id":"different"}]}}]});
    let mut d = draft(letter()).unwrap();
    assert!(original_present(&view, &d, "mine"));
    assert!(!original_present(&view, &d, "different"));
    d.sender = "other@test.invalid".into();
    assert!(!original_present(&view, &d, "mine"));
}

#[test]
fn history_offset_requires_a_reply_to_a_valid_page() {
    let mut data = letter();
    data["replyStart"] = json!(20);
    assert!(draft(data.clone()).is_err());
    data["replyToId"] = json!("older");
    assert_eq!(draft(data.clone()).unwrap().reply_start, Some(20));
    for start in [json!(0), json!(-1), json!("20"), json!(u32::MAX)] {
        data["replyStart"] = start;
        assert!(draft(data.clone()).is_err());
    }
}

type Calls = Arc<parking_lot::Mutex<Vec<(String, HashMap<String, String>, Bytes)>>>;
async fn mock(response: Value) -> (Composer, Calls, tokio::task::JoinHandle<()>) {
    let log = Calls::default();
    let calls = log.clone();
    let router = Router::new().route(
        "/{*path}",
        post(
            move |uri: Uri, Query(args): Query<HashMap<String, String>>, body: Bytes| {
                let path = uri.path();
                assert_eq!(args["sid"], "test");
                let reply = match (path, args.get("func").map_or("", String::as_str)) {
                    (XT_REPLY, "") | (XT5_REPLY, "getInitCompose") => {
                        json!({"code":"S_OK","var":{"id":"answer","bcc":["injected@test.invalid"]}})
                    }
                    ("/coremail/s/json", "mbox:compose") => json!({"code":"S_OK","var":"compose"}),
                    (
                        "/coremail/XT/jsp/upload.jsp" | "/coremail/XT5/jsp/upload.jsp",
                        "directData",
                    ) => {
                        json!({"code":"S_OK","var":{"attachmentId":1,"size":3}})
                    }
                    (SEND_PATH, "mbox:compose") => response.clone(),
                    (SEND_PATH, "") if args["isUserConfirmed"] == "true" => response.clone(),
                    _ => panic!("unexpected request"),
                };
                calls.lock().push((path.into(), args, body));
                async move { Json(reply) }
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let link = Url::parse(&format!(
        "http://{}/coremail/main.jsp?sid=test",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (
        Composer {
            edition: Edition::Xt,
            link,
            client: reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .into(),
        },
        log,
        server,
    )
}

#[tokio::test]
async fn compose_or_reply_upload_and_send_only_once() {
    let (_dir, app) = crate::tests::fixture();
    let (c, log, server) = mock(json!({"code":"S_OK","savedSent":{"mid":"new"}})).await;
    assert_eq!(c.begin(None).await.unwrap(), "compose");
    let id = c.begin(Some("original+123")).await.unwrap();
    assert_eq!(id, "answer");
    let parts = c
        .upload(&id, vec![("小结.txt".into(), b"abc".to_vec())])
        .await
        .unwrap();
    let r = Receipt::new("owner", "request", digest("same"));
    let d = draft(letter()).unwrap();
    let make = || c.delivery(id.clone(), &d, parts.clone());
    let (first, second) = tokio::join!(c.deliver(&app, &r, make()), c.deliver(&app, &r, make()));
    assert!(
        [first, second]
            .into_iter()
            .any(|r| r.ok().flatten().as_deref() == Some("new"))
    );
    assert!(r.sent(&app).unwrap());
    assert!(
        !Receipt::new("other", "request", digest("same"))
            .sent(&app)
            .unwrap()
    );
    assert!(
        Receipt::new("owner", "request", digest("changed"))
            .sent(&app)
            .is_err()
    );
    c.deliver(&app, &r, make()).await.unwrap();
    server.abort();
    let calls = log.lock();
    assert_eq!(calls.len(), 4);
    assert_eq!(&calls[0].2[..], b"{}");
    assert_eq!(&calls[1].2[..], b"ctype=reply&mid=original%2B123");
    assert_eq!(calls[2].1["composeId"], "answer");
    let file = String::from_utf8_lossy(&calls[2].2);
    assert!(file.contains("name=\"file\"") && file.contains("abc"));
    let sent: Value = serde_json::from_slice(&calls[3].2).unwrap();
    assert_eq!(sent["id"], "answer");
    assert_eq!(sent["action"], "deliver");
    let attrs = &sent["attrs"];
    assert!(attrs.get("from").is_none() && attrs.get("sender").is_none());
    for k in ["to", "cc", "bcc", "subject"] {
        assert_eq!(attrs[k], letter()[k])
    }
    assert_eq!(attrs["content"], d.text);
    assert_eq!(attrs["isHtml"], false);
    assert_eq!(attrs["saveSentCopy"], true);
    assert_eq!(
        attrs["attachments"],
        json!([{"type":"upload","id":1,"size":3,"name":"小结.txt"}])
    );
}
#[tokio::test]
async fn ambiguous_and_rejected_delivery_are_not_replayed() {
    for (result, code) in [
        (json!({"code":"FA_INVALID_ADDRESS"}), "MAIL_REJECTED"),
        (json!({"code":"S_OK","confirm":true}), "MAIL_UNCERTAIN"),
        (json!({"code":"S_OK","success":false}), "MAIL_UNCERTAIN"),
        (json!({"redirect":"login"}), "MAIL_UNCERTAIN"),
    ] {
        let (_dir, app) = crate::tests::fixture();
        let (c, log, server) = mock(result).await;
        let r = Receipt::new("owner", "key", digest("body"));
        let d = draft(letter()).unwrap();
        let make = || c.delivery("c".into(), &d, vec![]);
        assert_eq!(c.deliver(&app, &r, make()).await.unwrap_err().code, code);
        assert!(c.deliver(&app, &r, make()).await.is_err());
        assert_eq!(log.lock().len(), 1);
        server.abort();
    }
}

#[tokio::test]
async fn sending_is_a_protected_post_and_rejects_untrusted_input() {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;
    let (_dir, app) = crate::tests::fixture();
    for path in ["/api/mail/send", "/api/mail/sent", "/api/mail/history"] {
        let request = Request::builder()
            .uri(path)
            .method("POST")
            .header("host", "127.0.0.1:4319")
            .header("origin", "http://127.0.0.1:4319")
            .body(Body::from(letter().to_string()))
            .unwrap();
        let res = crate::router(app.clone(), None)
            .oneshot(request)
            .await
            .unwrap();
        assert_eq!(res.status(), 403);
        assert_eq!(
            crate::tests::call(&app, path, "GET", Value::Null).await.0,
            405
        );
    }
    let mut data = letter();
    data["attachments"] = json!([{"name":"private.txt","data":"YWJj".repeat(700_000)}]);
    let (_, err) = crate::tests::call(&app, "/api/mail/send", "POST", data.clone()).await;
    assert_eq!(err["code"], "MISSING_CREDENTIALS");
    data["sender"] = "untrusted".into();
    let (status, err) = crate::tests::call(&app, "/api/mail/send", "POST", data).await;
    assert_eq!(status, 400);
    assert!(!err.to_string().contains("private"));
    assert_eq!(
        app.db
            .lock()
            .query_row("SELECT count(*) FROM mail_receipts", [], |r| r
                .get::<_, u32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn mailbox_edition_is_derived_from_trusted_session_redirect_only() {
    let u = Url::parse("https://mail.bjut.edu.cn/coremail/main.jsp?sid=test").unwrap();
    assert_eq!(
        Edition::from_redirect(&u, "XT/index.jsp?sid=test").unwrap(),
        Edition::Xt
    );
    assert_eq!(
        Edition::from_redirect(&u, "/coremail/XT5/index.jsp?sid=test").unwrap(),
        Edition::Xt5
    );
    for invalid in [
        "https://other.invalid/coremail/XT/index.jsp?sid=test",
        "XT/index.jsp?sid=other",
        "XT/index.jsp?sid=test&extra=1",
        "XT/jsp/mail.jsp?sid=test",
        "/login",
        "XT/index.jsp?sid=test#other",
    ] {
        assert!(Edition::from_redirect(&u, invalid).is_err());
    }
}
#[tokio::test]
async fn xt5_mailbox_uses_its_own_reply_initialization() {
    let (mut c, log, server) = mock(json!({"code":"S_OK"})).await;
    c.edition = Edition::Xt5;
    let id = c.begin(Some("original+123")).await.unwrap();
    let files = c
        .upload(&id, vec![("file.txt".into(), b"abc".to_vec())])
        .await
        .unwrap();
    let call = c
        .delivery(id, &draft(letter()).unwrap(), files)
        .build()
        .unwrap();
    assert_eq!(call.url().path(), SEND_PATH);
    assert!(
        call.url()
            .query_pairs()
            .any(|(k, v)| k == "func" && v == "mbox:compose")
    );
    server.abort();
    let list = log.lock();
    assert_eq!(list[0].0, XT5_REPLY);
    assert_eq!(
        &list[0].2[..],
        b"mid=original%2B123&ctype=reply&returnInfo=true"
    );
    assert_eq!(list[1].0, "/coremail/XT5/jsp/upload.jsp");
}
