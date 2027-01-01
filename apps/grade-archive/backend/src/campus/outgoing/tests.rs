use super::*;
use axum::{Router, body::Bytes, extract::Query, http::Uri, routing::post};
use bjut_sdk::my::mail::Mailbox;
use url::Url;
const XT_REPLY: &str = "/coremail/XT/jsp/compose.jsp";
const XT5_REPLY: &str = "/coremail/XT5/jsp/mail.jsp";
const SEND_PATH: &str = "/coremail/common/mbox/compose.jsp";

use std::{collections::HashMap, sync::Arc};

fn letter() -> Value {
    json!({"mailboxId":"box","sender":"sender@test.invalid","to":["a+label@test.invalid"],
        "cc":["cc@test.invalid"],"bcc":["bcc@test.invalid"],
        "subject":"问候","text":"第一行\n<正文>","requestId":"ab01".repeat(8)})
}
fn draft(v: Value) -> Result<Mail> {
    let d: Draft = serde_json::from_value(v).map_err(|_| Error::invalid("bad"))?;
    d.into_mail().map(|(mail, _)| mail)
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
        assert!(draft(data).is_err());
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
async fn mock(response: Value, xt5: bool) -> (Mailbox, Calls, tokio::task::JoinHandle<()>) {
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
                    ("/coremail/s/json","mbox:listMessages")=>json!({"code":"S_OK","total":1,"var":[{"id":"original+123","receivedDate":"2026-01-01 00:00:00"}]}),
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
                if args.get("func").is_none_or(|v| v!="mbox:listMessages"){
                    calls.lock().push((path.into(),args,body));
                }
                async move { Json(reply) }
            },
        ).get(move ||async move {axum::response::Redirect::temporary(if xt5{"/coremail/XT5/index.jsp?sid=test"}else{"/coremail/XT/index.jsp?sid=test"})}),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let link = Url::parse(&format!(
        "http://{}/coremail/main.jsp?sid=test",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (Mailbox::loopback(link).unwrap(), log, server)
}

#[tokio::test]
async fn compose_or_reply_upload_and_send_only_once() {
    let (_dir, app) = crate::tests::fixture();
    let (c, log, server) = mock(json!({"code":"S_OK","savedSent":{"mid":"new"}}), false).await;
    let r = Receipt::new("owner", "request", digest("same"));
    let d = draft(letter()).unwrap();
    // Only begin a new draft, without submitting it.
    let unsent = c.prepare(draft(letter()).unwrap()).await.unwrap();
    let mut reply = letter();
    reply["replyToId"] = "original+123".into();
    reply["attachments"] = json!([{"name":"小结.txt","data":"YWJj"}]);
    let prepared = c.prepare(draft(reply).unwrap()).await.unwrap();
    let (first, second) = tokio::join!(biased;deliver(&app,&r,prepared),deliver(&app,&r,unsent));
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
    assert!(!r.reserve(&app).unwrap());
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
        let (c, log, server) = mock(result, false).await;
        let r = Receipt::new("owner", "key", digest("body"));
        let prep = c.prepare(draft(letter()).unwrap()).await.unwrap();
        assert_eq!(deliver(&app, &r, prep).await.unwrap_err().code, code);
        assert!(r.sent(&app).is_err());
        assert!(!r.reserve(&app).unwrap());
        assert_eq!(log.lock().iter().filter(|c| c.0 == SEND_PATH).count(), 1);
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

#[tokio::test]
async fn xt5_mailbox_uses_its_own_reply_initialization() {
    let (mail, log, server) = mock(json!({"code":"S_OK"}), true).await;
    let mut reply = letter();
    reply["replyToId"] = "original+123".into();
    reply["attachments"] = json!([{"name":"file.txt","data":"YWJj"}]);
    mail.prepare(draft(reply).unwrap())
        .await
        .unwrap()
        .send()
        .await
        .unwrap();
    server.abort();
    let list = log.lock();
    assert_eq!(list[2].0, SEND_PATH);
    assert_eq!(list[2].1["func"], "mbox:compose");
    assert_eq!(list[0].0, XT5_REPLY);
    assert_eq!(
        &list[0].2[..],
        b"mid=original%2B123&ctype=reply&returnInfo=true"
    );
    assert_eq!(list[1].0, "/coremail/XT5/jsp/upload.jsp");
}

#[tokio::test]
async fn both_editions_deliver_nested_html_with_the_original_reply_and_attachments() {
    let sample: Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/reply-history.json"
    ))
    .unwrap();
    for xt5 in [false, true] {
        let (mail, log, server) = mock(json!({"code":"S_OK"}), xt5).await;
        let mut data = letter();
        data["replyToId"] = sample["header"]["id"].clone();
        data["subject"] = sample["subject"].clone();
        data["text"] = sample["reply"].clone();
        data["history"] = sample["history"].clone();
        data["attachments"] = json!([{"name":"file.txt","data":"YWJj"}]);
        let request: Draft = serde_json::from_value(data).unwrap();
        let (draft, history) = request.into_mail().unwrap();
        let ready = mail.prepare_with_history(draft, &history).await.unwrap();
        assert!(!log.lock().iter().any(|call| call.0 == SEND_PATH));
        ready.send().await.unwrap();
        server.abort();
        let list = log.lock();
        assert_eq!(list[0].0, if xt5 { XT5_REPLY } else { XT_REPLY });
        assert!(String::from_utf8_lossy(&list[0].2).contains("mid=original%2B123"));
        assert_eq!(list.iter().filter(|c| c.0 == SEND_PATH).count(), 1);
        let sent: Value = serde_json::from_slice(&list.last().unwrap().2).unwrap();
        let attrs = &sent["attrs"];
        assert_eq!(attrs["isHtml"], true);
        assert_eq!(attrs["charset"], "UTF-8");
        assert_eq!(attrs["subject"], "Re: 作业安排");
        assert_eq!(attrs["attachments"][0]["name"], "file.txt");
        assert_eq!(attrs["to"], letter()["to"]);
        let html = attrs["content"].as_str().unwrap();
        assert_eq!(html.matches("<blockquote ").count(), 3);
        assert!(html.ends_with("</blockquote></blockquote></blockquote></div>"));
        assert!(html.contains("谢谢老师 😄<br>我会按时提交。"));
        assert!(html.contains("A &lt; B &amp; C"));
        assert!(html.contains("学生 &lt;student@example.invalid&gt; 写道："));
        assert_eq!(html.matches("teacher@example.invalid").count(), 2);
        let positions = [
            "谢谢老师",
            "#5046cf",
            "下周交",
            "#007e96",
            "老师好",
            "#16803c",
            "请完成练习",
        ]
        .map(|part| html.find(part).unwrap());
        assert!(positions.is_sorted());
    }
}

#[test]
fn only_typed_history_can_accompany_a_reply() {
    let mut data = letter();
    let quote = json!({"attribution":"张老师 写道：","text":"上次内容"});
    data["history"] = json!([quote]);
    assert!(draft(data.clone()).is_err());
    data["replyToId"] = json!("original+123");
    draft(data.clone()).unwrap();
    for history in [
        json!([{"attribution":"冒用\n地址","text":"正文"}]),
        json!([{"attribution":"老师","html":"<p>HTML</p>"}]),
        json!([{"attribution":"老师","text":"a\u{0}b"}]),
        json!(vec![quote; 33]),
    ] {
        data["history"] = history;
        assert!(draft(data.clone()).is_err());
    }
    data["history"] = json!([]);
    data["isHtml"] = json!(true);
    assert!(draft(data).is_err());
}
