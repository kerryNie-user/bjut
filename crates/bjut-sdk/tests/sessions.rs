#![cfg(feature = "test-support")]
use bjut_sdk::{
    AccessPolicy, BjutClient, Config, Credentials, Error, ErrorKind, Result,
    transport::{Connectivity, Fixture, campus::Routes},
};
use http::Response;
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering::SeqCst},
};

const USER: Credentials<'_> = Credentials {
    username: "demo",
    password: "synthetic",
};
const FORM: &str = r#"<form action="/login"><input name="yhm"><input type="password" name="mm"><input type="hidden" id="mmsfjm" value="0"></form>"#;

fn redirect(code: u16, location: &str) -> Result<Response<Vec<u8>>> {
    Ok(Response::builder()
        .status(code)
        .header("location", location)
        .body(Vec::new())
        .unwrap())
}

#[tokio::test]
async fn changing_the_network_on_the_final_login_response_discards_the_result() -> Result<()> {
    let current = Connectivity::default();
    let change = current.clone();
    let client = BjutClient::new(Config::default())?
        .with_routes(Arc::new(Routes::default()), current)
        .with_fixture(Fixture::new(move |req| match req.url().path() {
            "/xtgl/login_slogin.html" => Fixture::html(FORM),
            "/login" => {
                change.network_changed();
                Fixture::html("ok")
            }
            _ => panic!("unexpected request"),
        }));
    let error = client.jwglxt().login(USER).await.err().unwrap();
    assert_eq!(error.kind(), ErrorKind::NetworkChanged);
    Ok(())
}

#[tokio::test]
async fn password_post_is_never_replayed_and_direct_only_never_requires_a_gateway() -> Result<()> {
    for code in [307, 308] {
        let times = Arc::new(AtomicUsize::new(0));
        let sent = times.clone();
        let client = BjutClient::new(Config::default())?.with_fixture(Fixture::new(move |req| {
            match req.url().path() {
                "/xtgl/login_slogin.html" => Fixture::html(FORM),
                "/login" => {
                    sent.fetch_add(1, SeqCst);
                    redirect(code, "/login")
                }
                _ => panic!("unexpected request"),
            }
        }));
        let error = client.jwglxt().login(USER).await.err().unwrap();
        assert_eq!(error.kind(), ErrorKind::UpstreamChanged);
        assert_eq!(times.load(SeqCst), 1);
    }
    for (access, kind) in [
        (AccessPolicy::DirectOnly, ErrorKind::Network),
        (AccessPolicy::Auto, ErrorKind::NeedsInteraction),
    ] {
        let config = Config {
            access,
            ..Default::default()
        };
        let client = BjutClient::new(config)?.with_fixture(Fixture::new(|_| Err(Error::remote())));
        assert_eq!(
            client.jwglxt().login(USER).await.err().unwrap().kind(),
            kind
        );
    }
    Ok(())
}

#[tokio::test]
async fn cas_and_mail_history_are_scoped_and_read_receipts_remain_opt_in() -> Result<()> {
    let reads = Arc::new(AtomicUsize::new(0));
    let acknowledgements = reads.clone();
    let client = BjutClient::new(Config::default())?.with_fixture(Fixture::new(move |req|{
        let url = req.url();
        let query = |key: &str| url.query_pairs().find(|(k,_)| k == key).map(|(_,v)|v.into_owned()).unwrap_or_default();
        match (url.host_str().unwrap(),url.path(),req.method().as_str()) {
            ("my.bjut.edu.cn","/common/actionCasLogin","GET") if query("ticket").is_empty() => {
                let target = url::Url::parse_with_params("https://cas.bjut.edu.cn/login",[("service",url.as_str())])?;
                redirect(302,target.as_str())
            }
            ("cas.bjut.edu.cn","/login","GET") => Fixture::html(r#"<form id="loginForm"><input name="execution" value="e1s1"></form>"#),
            ("cas.bjut.edu.cn","/login","POST") => redirect(302,"https://my.bjut.edu.cn/common/actionCasLogin?ticket=example"),
            ("my.bjut.edu.cn","/common/actionCasLogin","GET") => redirect(302,"/page/site/index"),
            ("my.bjut.edu.cn","/site/sel_bind_mailbox_list","GET") =>
                Fixture::html(r#"{"e":0,"d":[{"id":"box","email":"example@test.invalid","total":3,"loginurl":"https://mail.bjut.edu.cn/coremail/main.jsp?sid=unpublished"}]}"#),
            ("mail.bjut.edu.cn","/coremail/s/json","POST") => {
                let body:serde_json::Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap())?;
                assert_eq!(query("sid"),"unpublished");
                match query("func").as_str() {
                    "mbox:listMessages" => {
                        assert_eq!(body["start"],20);
                        assert_eq!(body["limit"],20);
                        Fixture::html(r#"{"code":"S_OK","total":21,"var":[{"id":"sample","receivedDate":"2026-06-01 10:00:00","bcc":"unpublished","subject":"例题"}]}"#)
                    },
                    "mbox:readMessage" => {
                        assert_eq!(body["id"],"sample");
                        if body["markRead"] == true {
                            acknowledgements.fetch_add(1,SeqCst);
                        }
                        Fixture::html(r#"{"code":"S_OK","var":{"attachments":[
                            {"id":3,"filename":"练习.pdf","size":4,"url":"https://example.invalid/unpublished"},
                            {"id":4,"filename":"练习.pdf","size":4},
                            {"id":5,"filename":"拒绝重定向"},
                            {"id":6,"filename":"登录页面"},
                            {"id":7,"filename":"过大","size":33554433},
                            {"id":8,"filename":"空文本","size":0},
                            {"id":9,"filename":"过期"}
                        ],"bcc":"unpublished"}}"#)
                    },
                    _=>panic!("unexpected mail action")
                }
            }
            ("mail.bjut.edu.cn","/coremail/s/json","GET") => {
                assert_eq!(query("func"),"mbox:getMessageData");
                assert_eq!(query("mid"),"sample");
                assert_eq!(query("sid"),"unpublished");
                let bytes = |body:Vec<u8>| Ok(http::Response::builder().header("Content-Type","application/octet-stream").body(body).unwrap());
                match query("part").as_str() {
                    "3" => bytes(vec![0, 1, 2, 255]),
                    "4" => bytes(vec![255, 2, 1, 0]),
                    "5" => redirect(302,"https://example.invalid/unpublished"),
                    "6" => Fixture::html("<html>login</html>"),
                    "8" => bytes(vec![]),
                    "9" => Ok(http::Response::builder().header("Content-Type","application/json").body(br#"{"code":"DENIED"}"#.to_vec()).unwrap()),
                    _ => panic!("unexpected attachment request"),
                }
            }
            _=>panic!("unexpected service"),
        }
    }));
    let my = client.my().login(USER).await?;
    let mailbox = my.mail("box").await?;
    let page = mailbox.inbox(20).await?;
    assert_eq!(page.messages()[0].page_start, Some(20));
    let second = my.mail("box").await?;
    assert!(second.read(&page, "sample", true).await.is_err());
    let body = mailbox.read(&page, "sample", false).await?;
    assert_eq!(body.attachment_count, Some(7));
    let files = &body.attachments;
    assert_eq!(files.len(), 7);
    assert!(second.attachments(&page, "sample").await.is_err());
    assert_eq!(
        json!(mailbox.attachments(&page, "sample").await?),
        json!(files)
    );
    assert_ne!(files[0].id, files[1].id);
    assert_eq!(files[0].name, "练习.pdf");
    assert!(
        second
            .download_attachment(&page, "sample", &files[0].id)
            .await
            .is_err()
    );
    assert!(
        mailbox
            .download_attachment(&page, "other", &files[0].id)
            .await
            .is_err()
    );
    assert!(
        mailbox
            .download_attachment(&page, "sample", "3")
            .await
            .is_err()
    );
    assert!(
        mailbox
            .download_attachment(&page, "sample", &"0".repeat(64))
            .await
            .is_err()
    );
    let download = |n: usize| mailbox.download_attachment(&page, "sample", &files[n].id);
    assert_eq!(download(0).await?.data, [0, 1, 2, 255]);
    assert_eq!(download(1).await?.data, [255, 2, 1, 0]);
    for n in [2, 3, 6] {
        assert_eq!(
            download(n).await.err().unwrap().code,
            "MAIL_ATTACHMENT_UNAVAILABLE"
        );
    }
    assert_eq!(
        download(4).await.err().unwrap().code,
        "MAIL_ATTACHMENT_TOO_LARGE"
    );
    assert!(download(5).await?.data.is_empty());
    assert!(
        !json!([mailbox.info(), page, body])
            .to_string()
            .contains("unpublished")
    );
    assert_eq!(reads.load(SeqCst), 0);
    assert_eq!(
        mailbox.read(&page, "sample", true).await?.read_synced,
        Some(true)
    );
    assert_eq!(reads.load(SeqCst), 1);
    let sent = mailbox.sent(20).await?;
    assert_eq!(mailbox.read(&sent, "sample", true).await?.read_synced, None);
    assert_eq!(reads.load(SeqCst), 1);
    client.network_changed();
    assert!(second.into_browser_url().is_err());
    assert_eq!(
        mailbox.inbox(20).await.err().unwrap().kind(),
        ErrorKind::NetworkChanged
    );
    Ok(())
}
