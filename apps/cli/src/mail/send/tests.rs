use super::*;
use bjut_sdk::{BjutClient, Config, transport::Fixture};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering::SeqCst},
};

fn identity() -> Identity {
    Identity {
        username: String::from("demo").into(),
        secret: String::from("synthetic").into(),
        #[cfg(feature = "desktop-profile")]
        selection: None,
    }
}

fn json_mail() -> Value {
    json!({"to":["person@example.invalid"],"text":"只用于本地回归","subject":"回执测试",
        "requestId":"cb95bf91-5285-485c-a365-9b54eef38e5b"})
}

fn parse(data: Value) -> Result<Submission> {
    Submission::parse(data.to_string().as_bytes())
}

#[test]
fn local_validation_rejects_malformed_input_and_keeps_contents_private() {
    let mut draft = json_mail();
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("附件.txt");
    fs::write(&p, "abc").unwrap();
    draft["attachments"] = json!([p]);
    let result = parse(draft.clone()).unwrap().preview();
    assert_eq!(
        result,
        json!({"preview":true,"sent":false,"recipients":1,"attachments":1,"attachmentBytes":3})
    );
    for (name, bad) in [
        ("sender", json!("sender@example.invalid\nBcc:private")),
        ("requestId", json!("bad")),
        ("bcc", json!(["person@example.invalid"])),
        ("unknown", json!("value")),
        ("attachments", json!([d.path()])),
    ] {
        let mut invalid = draft.clone();
        invalid[name] = bad;
        assert!(parse(invalid).is_err());
    }
    fs::write(p, []).unwrap();
    assert!(parse(draft).is_err());
}

#[test]
fn concurrent_reservations_have_exactly_one_winner() {
    let dir = tempfile::tempdir().unwrap();
    let mail = parse(json_mail()).unwrap();
    let receipt = Receipt::new(dir.path(), mail.check_id().unwrap(), "user", &mail.draft).unwrap();
    let winners = std::thread::scope(|s| {
        let jobs = (0..12)
            .map(|_| s.spawn(|| receipt.reserve().unwrap()))
            .collect::<Vec<_>>();
        jobs.into_iter()
            .map(|h| h.join().unwrap())
            .filter(|v| *v)
            .count()
    });
    assert_eq!(winners, 1);
    assert_eq!(receipt.sent().unwrap_err().code, "MAIL_UNCERTAIN");
    let bytes = fs::read_to_string(&receipt.path).unwrap();
    assert_eq!(bytes.len(), 64 + 8);
    assert!(!bytes.contains("user") && !bytes.contains("example.invalid"));
}

// The client never leaves the process. The fixture also verifies that only
// the deliver step sees a complete message and that a lost reply is final.
fn provider(deliveries: Arc<AtomicUsize>, outcome: &'static str) -> BjutClient {
    BjutClient::new(Config::default()).unwrap().with_fixture(Fixture::new(move |req|{
        let redirect = |location| Ok(http::Response::builder().status(302).header("location",location).body(vec![]).unwrap());
        let url=req.url();
        let text=match (url.host_str().unwrap(),url.path(),req.method().as_str()){
            ("my.bjut.edu.cn","/common/actionCasLogin","GET") if url.query_pairs().any(|(k,_)|k=="ticket")=>return redirect("/page/site/index"),
            ("my.bjut.edu.cn","/common/actionCasLogin","GET")=>return redirect(
                "https://cas.bjut.edu.cn/login?service=https%3A%2F%2Fmy.bjut.edu.cn%2Fcommon%2FactionCasLogin%3Fredirect_url%3Dhttps%3A%2F%2Fmy.bjut.edu.cn%2F"),
            ("cas.bjut.edu.cn","/login","GET")=>return redirect("https://my.bjut.edu.cn/common/actionCasLogin?ticket=opaque"),
            ("my.bjut.edu.cn","/site/sel_bind_mailbox_list","GET")=>
                r#"{"e":0,"d":[{"id":"box","email":"sender@test.invalid","total":0,"loginurl":"https://mail.bjut.edu.cn/coremail/main.jsp?sid=opaque"}]}"#,
            ("mail.bjut.edu.cn","/coremail/main.jsp","GET")=>return redirect("/coremail/XT5/index.jsp?sid=opaque"),
            ("mail.bjut.edu.cn","/coremail/s/json","POST")=>{
                assert_eq!(req.body().unwrap().as_bytes().unwrap(),b"{}");
                r#"{"code":"S_OK","var":{"id":"sample"}}"#
            }
            ("mail.bjut.edu.cn","/coremail/XT5/jsp/upload.jsp","POST")=>{
                assert_eq!(req.headers()["content-type"].to_str().unwrap().split(';').next(),Some("multipart/form-data"));
                r#"{"code":"S_OK","var":{"attachmentId":8,"size":3}}"#
            }
            ("mail.bjut.edu.cn","/coremail/common/mbox/compose.jsp","POST")=>{
                let payload: Value =serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
                assert_eq!(payload["action"],"deliver");
                assert_eq!(payload["attrs"]["saveSentCopy"],true);
                assert_eq!(payload["attrs"]["content"],"只用于本地回归");
                assert_eq!(payload["attrs"]["to"],json!(["person@example.invalid"]));
                assert_eq!(payload["attrs"]["attachments"][0]["id"],8);
                deliveries.fetch_add(1,SeqCst);
                outcome
            }
            _=>panic!("unexpected fixture request")
        };
        Fixture::html(text)
    }))
}

#[tokio::test]
async fn success_rejection_and_uncertain_results_never_trigger_a_second_delivery() {
    for (outcome, expected) in [
        (
            r#"{"code":"S_OK","var":{"savedSent":{"mid":"opaque"}}}"#,
            None,
        ),
        ("lost reply", Some("MAIL_UNCERTAIN")),
        (r#"{"code":"FA_INVALID_ADDRESS"}"#, Some("MAIL_REJECTED")),
    ] {
        let deliveries = Arc::new(AtomicUsize::new(0));
        let client = provider(deliveries.clone(), outcome);
        let user = identity();
        let my = client.my().login(user.credentials()).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut input = json_mail();
        let file = dir.path().join("资料.txt");
        fs::write(&file, b"abc").unwrap();
        input["attachments"] = json!([file]);
        let mut wrong = input.clone();
        wrong["sender"] = json!("wrong@test.invalid");
        assert!(
            parse(wrong)
                .unwrap()
                .deliver_in(&my, &user, dir.path())
                .await
                .is_err()
        );
        assert_eq!(deliveries.load(SeqCst), 0);
        let once = parse(input.clone())
            .unwrap()
            .deliver_in(&my, &user, dir.path())
            .await;
        let again = parse(input.clone())
            .unwrap()
            .deliver_in(&my, &user, dir.path())
            .await;
        if let Some(code) = expected {
            assert_eq!(once.unwrap_err().code, code);
            assert!(again.is_err());
        } else {
            assert_eq!(
                once.unwrap(),
                json!({"sent":true,"alreadySent":false,"receiptSaved":true})
            );
            assert_eq!(again.unwrap(), json!({"sent":true,"alreadySent":true}));
        }
        input["subject"] = json!("改了主题");
        assert!(
            parse(input)
                .unwrap()
                .deliver_in(&my, &user, dir.path())
                .await
                .is_err()
        );
        assert_eq!(deliveries.load(SeqCst), 1);
    }
}
