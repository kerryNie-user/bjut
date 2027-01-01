#![cfg(feature = "test-support")]
use bjut_sdk::{
    BjutClient, Config, Credentials, Error, ErrorKind,
    network::{AccountScope, Environment, PlanChange, State},
    transport::Fixture,
};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering::SeqCst},
};

const FORM: &str = r#"<form class="v-form" action="/Self/login/verify" method="post"><input name=account><input name=password><input name=checkcode></form>"#;
const DASHBOARD: &str = r#"<div class="row"><label>账号：</label><div><span>demo</span></div></div><dl><dt>3.50 元</dt><dd>账户余额</dd></dl>"#;
const ONLINE: &str =
    r#"[{"loginTime":"2026-12-17 00:01:02","ip":"192.0.2.1","sessionId":"private"}]"#;
const PLANS: &str = r#"<h2>预约套餐</h2><a class="pick-card" data-package="8"><span class="pick-card-title">套餐： 示例</span><span class="pick-card-content">描述： 每月20元</span></a><button id="submit"></button><script>$.post("doPackage", {csrftoken: 'example-csrf',serid:id})</script>"#;

fn credentials() -> Credentials<'static> {
    Credentials::new("demo", "mock-only")
}

#[tokio::test]
async fn lost_write_responses_are_reconciled_once_and_revocation_stops_old_handles() {
    let bookings = Arc::new(AtomicUsize::new(0));
    let removals = Arc::new(AtomicUsize::new(0));
    let (posted, logged_off) = (bookings.clone(), removals.clone());
    let fixture = Fixture::new(move |req| {
        let path = req.url().path();
        let data = match path {
            "/Self/login/" => FORM,
            "/Self/login/randomCode" => "",
            "/Self/login/verify" | "/Self/dashboard" => DASHBOARD,
            "/Self/dashboard/getOnlineList" if logged_off.load(SeqCst) == 0 => ONLINE,
            "/Self/dashboard/getOnlineList" => "[]",
            "/Self/dashboard/tooffline" => {
                logged_off.fetch_add(1, SeqCst);
                return Err(Error::remote());
            }
            "/Self/service/package" if posted.load(SeqCst) == 0 => PLANS,
            "/Self/service/package" => {
                r#"<div class="alert"><strong>当前已预约套餐：</strong><span>您已预约 2030-01-01 使用新套餐：示例 - 每月20元</span></div>"#
            }
            "/Self/service/doPackage" => {
                assert_eq!(req.method(), "POST");
                posted.fetch_add(1, SeqCst);
                return Err(Error::remote());
            }
            _ => panic!("unexpected fixture path"),
        };
        Fixture::html(data)
    });
    let sdk = BjutClient::new(Config::default())
        .unwrap()
        .with_fixture(fixture);
    let scope = AccountScope::default();
    let login = sdk.network().login_in(credentials(), &scope).await.unwrap();
    assert_eq!(login.billing().await.unwrap().balance, Some(3.5));
    let item = login.devices().await.unwrap().remove(0);
    let key = item.key.unwrap();
    let options = login.plans().await.unwrap();
    let fresh = sdk.network().login_in(credentials(), &scope).await.unwrap();
    let other = sdk.network().login(credentials()).await.unwrap();
    assert!(other.disconnect(&key).await.is_err());
    assert_eq!(removals.load(SeqCst), 0);
    fresh.disconnect(&key).await.unwrap();
    assert!(login.disconnect(&key).await.is_err());
    assert_eq!(removals.load(SeqCst), 1);
    let change = |confirm| PlanChange {
        plan: "8".into(),
        revision: options.revision.clone(),
        confirm,
    };
    assert!(other.change_plan(change(true)).await.is_err());
    assert!(fresh.change_plan(change(false)).await.is_err());
    assert_eq!(bookings.load(SeqCst), 0);
    assert_eq!(
        fresh.change_plan(change(true)).await.unwrap().unwrap().name,
        "示例"
    );
    assert!(login.change_plan(change(true)).await.is_err());
    assert_eq!(bookings.load(SeqCst), 1);
    scope.revoke();
    assert!(fresh.devices().await.is_err());
    assert!(login.plans().await.is_err());
    assert!(sdk.network().login_in(credentials(), &scope).await.is_err());
    assert!(other.plans().await.is_ok());
}

#[tokio::test]
async fn revocation_during_a_write_never_queries_or_modifies_the_old_account_again() {
    for operation in ["tooffline", "doPackage", "undoPackage"] {
        let scope = AccountScope::default();
        let account = scope.clone();
        let writes = Arc::new(AtomicUsize::new(0));
        let calls = writes.clone();
        let reserved = format!(
            r#"<div class="alert"><strong>当前已预约套餐：</strong><span>您已预约 2030-01-01 使用新套餐：原套餐 - 每月免费</span></div><button>取消预约</button><script>var AJAXCSRFTOKEN = "synthetic"; $.post("undoPackage",{{}})</script>{PLANS}"#
        );
        let client = BjutClient::new(Config::default())
            .unwrap()
            .with_fixture(Fixture::new(move |req| {
                assert!(!account.is_revoked(), "request after account switch");
                let path = req.url().path();
                match path {
                    "/Self/login/" => Fixture::html(FORM),
                    "/Self/login/randomCode" => Fixture::html(""),
                    "/Self/login/verify" => Fixture::html(DASHBOARD),
                    "/Self/dashboard/getOnlineList" => Fixture::html(ONLINE),
                    "/Self/service/package" if operation == "undoPackage" => {
                        Fixture::html(reserved.clone())
                    }
                    "/Self/service/package" => Fixture::html(PLANS),
                    "/Self/dashboard/tooffline"
                    | "/Self/service/doPackage"
                    | "/Self/service/undoPackage" => {
                        assert_eq!(path.rsplit('/').next().unwrap(), operation);
                        calls.fetch_add(1, SeqCst);
                        account.revoke();
                        Err(Error::remote())
                    }
                    _ => panic!("unexpected request"),
                }
            }));
        let session = client
            .network()
            .login_in(credentials(), &scope)
            .await
            .unwrap();
        let error = if operation == "tooffline" {
            let key = session.devices().await.unwrap().remove(0).key.unwrap();
            session.disconnect(&key).await.unwrap_err()
        } else {
            let revision = session.plans().await.unwrap().revision;
            session
                .change_plan(PlanChange {
                    plan: "8".into(),
                    revision,
                    confirm: true,
                })
                .await
                .err()
                .unwrap()
        };
        assert_eq!(error.kind(), ErrorKind::OutcomeUnknown);
        assert_eq!(writes.load(SeqCst), 1);
    }
}

#[tokio::test]
async fn unresolved_logoff_never_resubmits() {
    let count = Arc::new(AtomicUsize::new(0));
    let written = count.clone();
    let sdk = BjutClient::new(Config::default())
        .unwrap()
        .with_fixture(Fixture::new(move |req| match req.url().path() {
            "/Self/login/" => Fixture::html(FORM),
            "/Self/login/randomCode" => Fixture::html(""),
            "/Self/login/verify" => Fixture::html(DASHBOARD),
            "/Self/dashboard/getOnlineList" => Fixture::html(ONLINE),
            "/Self/dashboard/tooffline" => {
                written.fetch_add(1, SeqCst);
                Err(Error::remote())
            }
            _ => panic!("unexpected fixture path"),
        }));
    let session = sdk.network().login(credentials()).await.unwrap();
    let key = session.devices().await.unwrap().remove(0).key.unwrap();
    assert_eq!(
        session.disconnect(&key).await.unwrap_err().kind(),
        ErrorKind::OutcomeUnknown
    );
    assert_eq!(count.load(SeqCst), 1);
}

#[tokio::test]
async fn direct_login_is_bound_to_a_recent_captive_response_and_verified_after_submission() {
    let count = Arc::new(AtomicUsize::new(0));
    let n = count.clone();
    let sdk = BjutClient::new(Config::default())
        .unwrap()
        .with_fixture(Fixture::new(move |req| {
            assert_eq!(req.url().host_str(), Some("wlgn.bjut.edu.cn"));
            Fixture::html(match req.url().path() {
                "/drcom/chkstatus" if n.load(SeqCst) == 0 => r#"cb({"result":0})"#,
                "/drcom/chkstatus" => r#"cb({"result":1})"#,
                "/drcom/login" => {
                    n.fetch_add(1, SeqCst);
                    r#"cb({"result":"ok"})"#
                }
                _ => panic!("unexpected fixture path"),
            })
        }));
    let net = sdk.network();
    let stale = net.probe(Environment::Campus).await.unwrap();
    sdk.network_changed();
    assert!(stale.authenticate(credentials()).await.is_err());
    let current = net.probe(Environment::Campus).await.unwrap();
    assert_eq!(current.status().state, State::Captive);
    let result = current.authenticate(credentials()).await.unwrap();
    assert!(result.success);
    assert!(
        !result
            .connection_state()
            .unwrap()
            .to_string()
            .contains("mock-only")
    );
    let online = net.probe(Environment::Campus).await.unwrap();
    assert_eq!(online.status().state, State::Online);
    assert!(online.authenticate(credentials()).await.is_err());
    assert_eq!(count.load(SeqCst), 1);
}

#[tokio::test]
async fn dorm_auth_uses_only_the_portal_and_rechecks_the_connection() {
    use bjut_sdk::transport::Connectivity;
    let submissions = Arc::new(AtomicUsize::new(0));
    let sent = submissions.clone();
    let fixture = Fixture::new(move |req| {
        assert_eq!(req.url().host_str(), Some("10.21.221.98"));
        let reply = match req.url().path() {
            "/a79.htm" => r#"v46ip="192.0.2.5"; authloginport=801; vlanid="13""#,
            "/a40.js" => "jsVersion='4.2.1'",
            "/eportal/portal/page/loadConfig" => {
                r#"response({"code":1,"data":{"account_suffix":"@demo","login_method":1,"account_prefix":1,"custom_perceive":1}})"#
            }
            "/drcom/chkstatus" if sent.load(SeqCst) == 0 => r#"response({"result":"0"})"#,
            "/drcom/chkstatus" => r#"response({"result":"1"})"#,
            "/eportal/portal/login" => {
                assert_eq!(req.url().port(), Some(801));
                assert!(
                    req.url()
                        .query_pairs()
                        .any(|(k, v)| k == "user_account" && v == ",b,demo@demo")
                );
                assert_eq!(sent.fetch_add(1, SeqCst), 0);
                r#"response({"result":"1"})"#
            }
            _ => panic!("unexpected portal request"),
        };
        Fixture::html(reply)
    });
    let network = Connectivity::default();
    let sdk = BjutClient::new(Config {
        access: bjut_sdk::AccessPolicy::Auto,
        ..Config::default()
    })
    .unwrap()
    .with_routes(Arc::default(), network.clone())
    .with_fixture(fixture);
    #[cfg(feature = "webvpn")]
    let sdk = sdk.with_gateway_provider(|| async {
        panic!("portal authentication must not request a gateway")
    });
    let probe = || async { sdk.network().probe(Environment::Dorm).await.unwrap() };
    let stale = probe().await;
    assert_eq!(stale.status().state, State::Captive);
    network.network_changed();
    assert!(stale.authenticate(credentials()).await.is_err());
    let mismatch = probe()
        .await
        .authenticate(Credentials::new("demo@other", "mock-only"))
        .await
        .unwrap();
    assert_eq!(mismatch.code.as_deref(), Some("account_suffix_mismatch"));
    assert_eq!(submissions.load(SeqCst), 0);
    let ready = probe().await;
    network.gateway_changed();
    let login = ready.authenticate(credentials()).await.unwrap();
    assert!(login.success);
    assert_eq!(login.state, State::Online);
    assert_eq!(submissions.load(SeqCst), 1);
    assert!(login.connection_state().is_some());
    let output = serde_json::to_string(&login).unwrap();
    for private in ["mock-only", "192.0.2.5", "@demo", "context"] {
        assert!(!output.contains(private));
    }
    assert!(probe().await.authenticate(credentials()).await.is_err());
    assert_eq!(submissions.load(SeqCst), 1);
}
