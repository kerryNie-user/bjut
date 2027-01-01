#![cfg(feature = "test-support")]
use chaoxing_sdk::{ChaoxingClient, ErrorKind, Fixture, Result};
use http::Response;

fn redirect(code: u16, to: &str) -> Result<Response<Vec<u8>>> {
    Ok(Response::builder()
        .status(code)
        .header("location", to)
        .body(Vec::new())
        .unwrap())
}

const LOGIN: &str = r#"<input id="t" value="true">"#;
const ACCEPTED: &str = r#"{"status":true,"url":"https://i.chaoxing.com/home"}"#;
const FILE: &str = r#"<div class="dataBody"><div class="dataBody_td" type="file" id="10" dataname="notes.pdf"><div class="operate_down"><a href="/download?key=unpublished"></a></div></div></div>"#;

#[tokio::test]
async fn bad_login_targets_and_challenges_never_replay_credentials() {
    for (case, expected) in [
        ("challenge", ErrorKind::NeedsInteraction),
        ("foreign", ErrorKind::InvalidInput),
        ("repeat", ErrorKind::UpstreamChanged),
        ("redirect", ErrorKind::NeedsInteraction),
        ("bad", ErrorKind::Authentication),
    ] {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        let writes = Arc::new(AtomicUsize::new(0));
        let count = writes.clone();
        let client = ChaoxingClient::new().with_fixture(Fixture::new(move |req| {
            assert_eq!(req.url().host_str(), Some("passport2.chaoxing.com"));
            if req.method() == "GET" {
                assert_eq!(req.url().path(), "/login");
                return Fixture::html(LOGIN);
            }
            assert_eq!(req.url().path(), "/fanyalogin");
            assert_eq!(count.fetch_add(1, Ordering::SeqCst), 0);
            match case {
                "challenge" => Fixture::html(r#"{"containTwoFactorLogin":true}"#),
                "foreign" => Fixture::html(
                    r#"{"status":true,"url":"https://chaoxing.com.other.invalid/unpublished"}"#,
                ),
                "repeat" => redirect(307, "/unpublished"),
                "redirect" => Fixture::html(r#"{"status":true,"url":"/login"}"#),
                _ => Fixture::html(r#"{"status":false,"msg2":"unpublished"}"#),
            }
        }));
        let error = client.login("demo", "synthetic").await.err().unwrap();
        assert_eq!(error.kind(), expected);
        assert!(!format!("{error:?}").contains("unpublished"));
        assert_eq!(writes.load(Ordering::SeqCst), 1);
    }
}

fn client(case: &'static str) -> ChaoxingClient {
    ChaoxingClient::new().with_fixture(Fixture::new(move |req| {
        let url = req.url();
        let reply = match url.path() {
            "/login" => LOGIN,
            "/fanyalogin" => ACCEPTED,
            "/home" | "/visit/interaction" => "",
            "/mooc2-ans/visit/courselistdata" => r#"<a href="/stucoursemiddle?courseid=1&amp;clazzid=2&amp;cpi=3">测试课</a>"#,
            "/stucoursemiddle" => r#"<iframe src="/coursedata/stu-datalist"></iframe>"#,
            "/coursedata/stu-datalist" if case == "folders" => {
                let param = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_,v)|v.into_owned()).unwrap_or_default();
                match (param("dataId").as_str(), param("pages").as_str()) {
                    ("7", "1") => r#"<div class="dataBody"><input id="totalPages" value="2"><div class="dataBody_td" id="50" type="file" isdown="0" dataname="restricted"></div></div>"#,
                    ("7", "2") => FILE,
                    ("8", _) => r#"<div class="NoResult"></div>"#,
                    _ => r#"<div class="dataBody"><div class="dataBody_td" type="afolder" id="7" dataname="讲义"></div><div class="dataBody_td" type="afolder" id="8" dataname="讲义"></div></div>"#,
                }
            },
            "/coursedata/stu-datalist" => FILE,
            "/download" => {
                let builder = Response::builder();
                return Ok(match case {
                    "short" => builder.header("content-length", "9").body(vec![0; 4]),
                    "excess" => builder.header("content-length", "2").body(vec![0; 4]),
                    "empty" => builder.body(vec![]),
                    "partial" => builder.status(206).body(vec![0; 4]),
                    "login" => builder.header("content-type", "text/html;charset=UTF-8").body(b"login".to_vec()),
                    "cdn" => return redirect(302, "https://d0.cldisk.com/blob"),
                    "foreign" => return redirect(302, "https://external.invalid/private"),
                    _ => unreachable!(),
                }.unwrap());
            }
            "/blob" => {
                assert_eq!(url.host_str(), Some("d0.cldisk.com"));
                assert!(req.headers().get("cookie").is_none() && req.headers().get("authorization").is_none());
                assert_eq!(req.method(), "GET");
                assert!(!req.headers()["referer"].to_str().unwrap().contains("unpublished"));
                return Fixture::html("ok");
            }
            _ => panic!("unexpected endpoint"),
        };
        Fixture::html(reply)
    }))
}

#[tokio::test]
async fn named_siblings_are_distinct_and_pages_belong_to_their_parent() -> Result<()> {
    let session = client("folders").login("demo", "synthetic").await?;
    let courses = session.courses().await?;
    let tree = session.materials(&courses[0]).await?;
    assert_eq!(tree.folders.len(), 2);
    assert_eq!(tree.folders[0].name, tree.folders[1].name);
    assert_eq!(tree.folders[0].unavailable, ["restricted"]);
    assert_eq!(tree.folders[0].files[0].id, "10");
    assert_eq!(tree.folders[1].id.as_deref(), Some("8"));
    assert!(tree.folders[1].files.is_empty());
    assert!(!serde_json::to_string(&tree)?.contains("unpublished"));
    assert!(!serde_json::to_string(&courses)?.contains("cpi"));
    Ok(())
}

#[tokio::test]
async fn interrupted_and_untrusted_files_do_not_become_valid_files() -> Result<()> {
    for case in [
        "short", "excess", "empty", "partial", "login", "foreign", "cdn",
    ] {
        let session = client(case).login("demo", "synthetic").await?;
        let courses = session.courses().await?;
        let tree = session.materials(&courses[0]).await?;
        let stream = session.download(&tree.files[0]).await;
        match case {
            "partial" => assert_eq!(stream.err().unwrap().kind(), ErrorKind::Interrupted),
            "login" => assert_eq!(stream.err().unwrap().kind(), ErrorKind::UpstreamChanged),
            "foreign" => assert_eq!(stream.err().unwrap().kind(), ErrorKind::InvalidInput),
            "cdn" => {
                let mut stream = stream?;
                assert_eq!(stream.next_chunk().await?.unwrap().as_ref(), b"ok");
                assert!(stream.next_chunk().await?.is_none());
            }
            _ => {
                let mut stream = stream?;
                if case == "short" {
                    assert_eq!(stream.next_chunk().await?.unwrap().len(), 4);
                }
                for _ in 0..2 {
                    assert_eq!(
                        stream.next_chunk().await.unwrap_err().kind(),
                        ErrorKind::Interrupted
                    );
                }
            }
        }
    }
    Ok(())
}
