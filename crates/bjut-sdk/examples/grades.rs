//! Run with --features test-support to use only in-memory, synthetic data.
use bjut_sdk::{BjutClient, Config, Credentials};

#[cfg(feature = "test-support")]
fn demo() -> bjut_sdk::transport::Fixture {
    use bjut_sdk::transport::Fixture;
    use std::sync::atomic::{AtomicUsize, Ordering};
    let steps = AtomicUsize::new(0);
    Fixture::new(move |req| {
        assert_eq!(req.url().host_str(), Some("jwglxt.bjut.edu.cn"));
        let step = steps.fetch_add(1, Ordering::SeqCst);
        let fields = req
            .body()
            .and_then(|body| body.as_bytes())
            .unwrap_or_default();
        let form = std::str::from_utf8(fields).unwrap();
        match (step, req.method().as_str(), req.url().path()) {
            (0, "GET", "/xtgl/login_slogin.html") => Fixture::html(
                r#"<form action="/login"><input name="yhm"><input type="password" name="mm"><input type="hidden" id="mmsfjm" value="0"></form>"#,
            ),
            (1, "POST", "/login") => {
                assert!(form.contains("yhm=sample") && form.contains("mm=synthetic"));
                Fixture::html("<main>ok</main>")
            }
            (2 | 3, "POST", "/cjcx/cjcx_cxDgXscj.html") => {
                assert_eq!(form.contains("xnm=2026&xqm=12"), step == 3);
                Fixture::html(
                    r#"{"totalCount":1,"items":[{"xnm":"2026","xqm":"12","jxb_id":"demo","xf":"2.5","cj":"92","kcmc":"测试课程","kch":"CS01"}]}"#,
                )
            }
            _ => panic!("unexpected request"),
        }
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = BjutClient::new(Config::default())?;
    #[cfg(feature = "test-support")]
    let (client, user, secret) = (
        client.with_fixture(demo()),
        String::from("sample"),
        String::from("synthetic"),
    );
    #[cfg(not(feature = "test-support"))]
    let (user, secret) = (
        rpassword::prompt_password("教务账号（隐藏输入） ")?,
        rpassword::prompt_password("教务密码 ")?,
    );
    let secret = zeroize::Zeroizing::new(secret);
    let session = client
        .jwglxt()
        .login(Credentials::new(&user, &secret))
        .await?;
    let grades = session.grades().await?;
    #[cfg(feature = "test-support")]
    {
        assert_eq!(grades.len(), 1);
        assert_eq!(grades[0].term_code, "2026-2027-2");
        assert_eq!(grades[0].score_numeric, Some(92.0));
        client.network_changed();
        assert_eq!(
            session.grades().await.unwrap_err().kind(),
            bjut_sdk::ErrorKind::NetworkChanged
        );
    }
    println!("共读取 {} 条成绩", grades.len());
    Ok(())
}
