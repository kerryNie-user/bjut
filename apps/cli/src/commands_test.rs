//! Exercise command parsing, real protocol clients, structured results and
//! terminal formatting together. No CLI flag can enable this fixture.
use super::*;
use bjut_sdk::transport::Fixture;

fn campus_fixture() -> BjutClient {
    let responses = Fixture::new(|req| {
        let redirect = |location| {
            Ok(http::Response::builder()
                .status(302)
                .header("location", location)
                .body(Vec::new())
                .unwrap())
        };
        let url = req.url();
        let reply = match (url.host_str().unwrap(), url.path(), req.method().as_str()) {
            ("jwglxt.bjut.edu.cn", "/xtgl/login_slogin.html", "GET") => {
                r#"<form action="/login"><input name=yhm><input type=password name=mm><input type=hidden id=mmsfjm value=0></form>"#
            }
            ("jwglxt.bjut.edu.cn", "/login", "POST") => "ok",
            ("jwglxt.bjut.edu.cn", "/cjpmtj/cjpmtj_cxLnCjpmtjIndex.html", "POST") => {
                let fields = req.body().unwrap().as_bytes().unwrap();
                if String::from_utf8_lossy(fields).contains("tjlx=2") {
                    r#""没有访问权限""#
                } else {
                    r#"{"items":[],"totalCount":0}"#
                }
            }
            ("jwglxt.bjut.edu.cn", "/cjcx/cjcx_cxDgXscj.html", "POST") => {
                r#"{"totalCount":1,"items":[{"jxb_id":"1","kcmc":"模拟成绩","kch":"X","cj":"通过","xf":"2","xnm":"2026","xqm":"3"}]}"#
            }
            ("jwglxt.bjut.edu.cn", "/xtgl/index_cxAreaFive.html", "GET") => "",
            ("jwglxt.bjut.edu.cn", "/kbcx/xskbcx_cxXsgrkb.html", "POST") => {
                r#"{"xsxx":{"XNM":2026,"XQM":3},"kbList":[{"kcmc":"模拟课表","kch":"X","xqj":"3","jcs":"3-4","zcd":"1-8周(双)","cdmc":"1教101","xqh_id":"1"}],"jfckbkg":true,"xkkg":true}"#
            }
            ("jwglxt.bjut.edu.cn", "/kbcx/xskbcx_cxRjc.html", "POST") => {
                r#"[{"jcmc":"3","qssj":"09:55","jssj":"10:40"}]"#
            }
            ("jwglxt.bjut.edu.cn", "/kwgl/kscx_cxXsksxxIndex.html", "GET") => {
                r#"<input id=isXs value=true><select id=cx_xnm><option selected value=2026></option></select><select id=cx_xqm><option selected value=3></option></select>"#
            }
            ("jwglxt.bjut.edu.cn", "/kwgl/kscx_cxXsksxxIndex.html", "POST") => {
                r#"{"totalCount":1,"totalPage":1,"currentPage":1,"items":[{"xh":"demo","xnm":2026,"xqm":3,"kcmc":"模拟考试","ksrq":"2027-01-11","kssj":"08:30","zwh":7}]}"#
            }
            ("jwglxt.bjut.edu.cn", "/cdjy/cdjy_cxKxcdlb.html", "GET") => {
                r#"<select id=dm_cx><option selected value="2026-3"></option></select><select id=xqh_id><option selected value="1">示例校区</option></select><script>ZXRQ=2026-09-07;ZDRQ=2027-01-31;ZXZC=1;</script>"#
            }
            ("jwglxt.bjut.edu.cn", "/cdjy/cdjy_cxXqjc.html", "GET") => {
                r#"{"lhList":[],"jcList":[{"JCMC":"1","SJD":"08:00-08:45"}]}"#
            }
            ("jwglxt.bjut.edu.cn", "/cdjy/cdjy_cxKxcdlb.html", "POST") => {
                r#"{"totalPage":1,"totalCount":2,"items":[{"cdmc":"1教101","cd_id":"1","zws":100},{"cdmc":"1教202","cd_id":"2"}]}"#
            }
            ("jwglxt.bjut.edu.cn", "/cdjy/cdjy_cxAtyycdSchedule.html", "POST") => {
                r#"{"jcList":[{"jcm":1,"jcmc":"1"}],"scheduleList":[{"cdmc":"1教101","cd_id":"1"}]}"#
            }
            ("my.bjut.edu.cn", "/common/actionCasLogin", "GET")
                if url.query_pairs().any(|(k, _)| k == "ticket") =>
            {
                return redirect("/page/site/index");
            }
            ("my.bjut.edu.cn", "/common/actionCasLogin", "GET") => {
                return redirect(
                    "https://cas.bjut.edu.cn/login?service=https%3A%2F%2Fmy.bjut.edu.cn%2Fcommon%2FactionCasLogin%3Fredirect_url%3Dhttps%3A%2F%2Fmy.bjut.edu.cn%2F",
                );
            }
            ("cas.bjut.edu.cn", "/login", "GET") => {
                return redirect("https://my.bjut.edu.cn/common/actionCasLogin?ticket=opaque");
            }
            ("my.bjut.edu.cn", "/site/sel_bind_mailbox_list", "GET") => {
                r#"{"e":0,"d":[{"id":"box","email":"example@test.invalid","total":1,"loginurl":"https://mail.bjut.edu.cn/coremail/main.jsp?sid=opaque"}]}"#
            }
            ("mail.bjut.edu.cn", "/coremail/s/json", "POST") => {
                let action = url.query_pairs().find(|(k, _)| k == "func").unwrap().1;
                let body: Value =
                    serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
                match action.as_ref() {
                    "mbox:listMessages" => {
                        r#"{"code":"S_OK","total":1,"var":[{"id":"mail","subject":"模拟邮件","receivedDate":"2026-10-01 08:00:00","bcc":"opaque"}]}"#
                    }
                    "mbox:readMessage" => {
                        assert_eq!(body["markRead"], false);
                        r#"{"code":"S_OK","var":{"attachments":[{"id":3,"filename":"文件.txt","size":3}]}}"#
                    }
                    _ => panic!("unexpected action"),
                }
            }
            ("mail.bjut.edu.cn", "/coremail/s/json", "GET") => {
                assert!(url.query_pairs().any(|(k, v)| k == "part" && v == "3"));
                return Ok(http::Response::builder()
                    .header("content-type", "text/plain")
                    .body(b"abc".to_vec())
                    .unwrap());
            }
            ("wlgn.bjut.edu.cn", "/drcom/chkstatus", "GET") => r#"cb({"result":1})"#,
            _ => panic!("unexpected campus request to {}", url.path()),
        };
        Fixture::html(reply)
    });
    BjutClient::new(Config::default())
        .unwrap()
        .with_fixture(responses)
}

fn learning_fixture() -> chaoxing_sdk::ChaoxingClient {
    use chaoxing_sdk::Fixture;
    chaoxing_sdk::ChaoxingClient::new().with_fixture(Fixture::new(|req|{
        Fixture::html(match req.url().path() {
            "/login" => r#"<input id=t value=true>"#,
            "/fanyalogin" => r#"{"status":true,"url":"https://i.chaoxing.com/home"}"#,
            "/home" | "/visit/interaction" => "",
            "/mooc2-ans/visit/courselistdata" => r#"<a href="/stucoursemiddle?courseid=1&amp;clazzid=2&amp;cpi=3&amp;key=opaque">模拟学习通课程</a>"#,
            _=>panic!("unexpected learning request"),
        })
    }))
}

#[tokio::test]
async fn commands_use_independent_clients_and_render_real_field_names() {
    let school = campus_fixture();
    let learning = learning_fixture();
    for (command, expected, service) in [
        ("login", "登录成功", Some(Service::Jwglxt)),
        ("grades", "模拟成绩", Some(Service::Jwglxt)),
        (
            "timetable --term 2026-2027-1",
            "模拟课表",
            Some(Service::Jwglxt),
        ),
        ("exams", "模拟考试", Some(Service::Jwglxt)),
        ("classrooms", "示例校区", Some(Service::Jwglxt)),
        (
            "classrooms --date 2026-09-07 --campus 1 --first 1 --last 1",
            "待确认  1 间",
            Some(Service::Jwglxt),
        ),
        ("mail inbox", "模拟邮件", Some(Service::My)),
        ("mail sent", "已发送", Some(Service::My)),
        (
            "mail attachments --message mail --start 20",
            "文件.txt",
            Some(Service::My),
        ),
        (
            "mail inbox --mailbox box --start 20",
            "未读",
            Some(Service::My),
        ),
        ("network status --portal campus", "已联网", None),
        (
            "learning courses",
            "模拟学习通课程",
            Some(Service::Learning),
        ),
    ] {
        let cli = Cli::parse_from(std::iter::once("bjut").chain(command.split_whitespace()));
        let identity = async |requested| {
            assert!(service == Some(requested));
            Ok(Identity {
                username: String::from("demo").into(),
                secret: String::from("synthetic").into(),
                #[cfg(feature = "desktop-profile")]
                selection: None,
            })
        };
        let data = execute(&cli, identity, |_| Ok(school.clone()), &learning)
            .await
            .unwrap_or_else(|failure| panic!("{command} {}", failure.code));
        let text = output::report(&cli.command, &data);
        assert!(text.contains(expected), "{command} returned {text}");
        for raw in ["opaque", "synthetic"] {
            assert!(!text.contains(raw));
            assert!(!data.to_string().contains(raw));
        }
    }
}

#[tokio::test]
async fn partial_rankings_keep_grades_and_distinguish_denied_from_empty() {
    let cli = Cli::parse_from(["bjut", "grades", "--rankings"]);
    let error = execute(
        &cli,
        async |_| {
            Ok(Identity {
                username: String::from("demo").into(),
                secret: String::from("synthetic").into(),
                #[cfg(feature = "desktop-profile")]
                selection: None,
            })
        },
        |_| Ok(campus_fixture()),
        &learning_fixture(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.exit, 6);
    let data = error.partial.unwrap();
    assert_eq!(data["grades"][0]["scoreText"], "通过");
    assert!(data["rankings"]["preview"].is_null());
    assert_eq!(data["rankings"]["result"], json!([]));
    assert_eq!(data["rankingErrors"]["preview"], "RANKINGS_DENIED");
    assert!(output::report(&cli.command, &data).contains("预览排名未能获取"));
    assert!(partial_code(bjut_sdk::transport::campus::changed()).is_err());
}

#[tokio::test]
async fn a_command_asks_once_when_several_services_need_webvpn() {
    use bjut_sdk::transport::{
        Interface,
        campus::{InterfaceProvider, Routes},
    };
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::SeqCst},
    };

    // This exercises the real fallback path without discovering any hardware.
    struct Offline;
    impl InterfaceProvider for Offline {
        fn interfaces(
            &self,
            _: bool,
        ) -> std::pin::Pin<Box<dyn Future<Output = bjut_sdk::Result<Vec<Interface>>> + Send + '_>>
        {
            Box::pin(async { Ok(vec![]) })
        }
    }
    let attempts = Arc::new(AtomicUsize::new(0));
    for run in 1..=2 {
        let client = BjutClient::new(Config {
            access: AccessPolicy::Auto,
            ..Config::default()
        })
        .unwrap()
        .with_routes(
            Arc::new(Routes::with_provider(Arc::new(Offline))),
            Default::default(),
        );
        let count = attempts.clone();
        let client = with_command_gateway(client, move || {
            count.fetch_add(1, SeqCst);
            async { Err(bjut_sdk::transport::campus::requires_gateway()) }
        });
        assert_eq!(attempts.load(SeqCst), run - 1);
        let user = bjut_sdk::Credentials::new("demo", "synthetic");
        let (my, academic) = (client.my(), client.jwglxt());
        let (a, b) = tokio::join!(my.login(user), academic.login(user));
        assert_eq!(a.err().unwrap().kind(), ErrorKind::NeedsInteraction);
        assert_eq!(b.err().unwrap().kind(), ErrorKind::NeedsInteraction);
        assert_eq!(attempts.load(SeqCst), run);
    }
}

#[tokio::test]
async fn attachment_commands_use_opaque_metadata_and_preserve_the_exact_bytes() {
    let home = tempfile::tempdir().unwrap();
    let dest = home.path().join("attachment.txt");
    let identity = async |service| {
        assert!(service == Service::My);
        Ok(Identity {
            username: "demo".to_string().into(),
            secret: "synthetic".to_string().into(),
            #[cfg(feature = "desktop-profile")]
            selection: None,
        })
    };
    let list = Cli::parse_from(["bjut", "mail", "attachments", "--message", "mail", "--sent"]);
    let files = execute(
        &list,
        identity,
        |_| Ok(campus_fixture()),
        &learning_fixture(),
    )
    .await
    .unwrap();
    let id = files["attachments"][0]["id"].as_str().unwrap();
    let cli = Cli::parse_from([
        "bjut",
        "mail",
        "download",
        "--message",
        "mail",
        "--sent",
        "--attachment",
        id,
        "--output",
        dest.to_str().unwrap(),
    ]);
    let status = execute(
        &cli,
        identity,
        |_| Ok(campus_fixture()),
        &learning_fixture(),
    )
    .await
    .unwrap();
    assert_eq!(status, json!({"downloaded":true,"bytes":3}));
    assert_eq!(std::fs::read(dest).unwrap(), b"abc");
}
