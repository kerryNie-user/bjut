mod dorm;
mod pause;
pub(crate) mod portal;
mod traffic;
pub(crate) mod wifi;
use crate::accounts::Service::Network as NetworkAccount;
use crate::{App, Error, Result, Value, json, platform, transport::string};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::header,
    response::{
        IntoResponse, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use futures_util::StreamExt;
use parking_lot::Mutex;
use portal::{failure, result};
use std::{
    convert::Infallible,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tokio::{
    sync::{Notify, broadcast, watch},
    time::{sleep, timeout},
};
use tokio_stream::wrappers::WatchStream;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/network", get(status))
        .route("/api/network/events", get(events))
        .route("/api/network/login", post(login))
        .route("/api/network/pause", post(pause::update))
        .route("/api/network/traffic", post(traffic::update))
        .route("/api/network/wifi-authorization", post(authorize))
}
struct Attempt {
    key: String,
    count: usize,
    blocked: bool,
    after: Instant,
    message: Option<String>,
    code: Option<String>,
}
impl Attempt {
    fn fail(&mut self, v: &Value) {
        self.message = Some(string(&v["message"]));
        self.code = Some(string(&v["code"]));
        self.after = Instant::now() + Duration::from_secs(60);
        self.blocked = matches!(
            v["code"].as_str(),
            Some(
                "credential_rejected"
                    | "setup_required"
                    | "account_suffix_mismatch"
                    | "unsupported_login_method"
                    | "login_failed"
                    | "clash_restore_failed"
            )
        );
    }
    fn ready(&self) -> bool {
        !self.blocked && self.count < 3 && Instant::now() >= self.after
    }
}
fn identity(v: &Value) -> Option<String> {
    if v["wifiConnected"] == false {
        return None;
    }
    let name = string(&v["ssid"]).to_ascii_lowercase();
    match wifi::environment(Some(&name)) {
        "campus" => Some("campus".into()),
        "dorm" => Some(format!("dorm:{name}")),
        _ if v["verification"] == "portal" => match v["environment"].as_str() {
            Some("campus") => Some("campus".into()),
            Some("dorm") => Some(format!("dorm:{}", string(&v["portalUrl"]))),
            _ => None,
        },
        _ => None,
    }
}
pub struct Network {
    tx: watch::Sender<Value>,
    notify: Notify,
    revision: AtomicU64,
    accounts: AtomicU64,
    attempt: Mutex<Option<Attempt>>,
    pending: Mutex<Option<broadcast::Sender<Value>>>,
    monitoring: AtomicBool,
    sleeping: watch::Sender<bool>,
    checking: AtomicBool,
    pub(crate) monitor_error: AtomicBool,
    last: Mutex<Option<Instant>>,
    pause: Mutex<Option<pause::Pause>>,
    traffic: Mutex<traffic::Monitor>,
    traffic_change: Notify,
}
impl Default for Network {
    fn default() -> Self {
        let initial = json!({
            "state": "unknown",
            "environment": "unknown",
            "ssid": null,
            "configured": false,
            "checking": false,
            "authenticating": false
        });
        Self {
            tx: watch::channel(initial).0,
            notify: Notify::new(),
            revision: AtomicU64::new(0),
            accounts: AtomicU64::new(0),
            attempt: Mutex::new(None),
            pending: Mutex::new(None),
            monitoring: AtomicBool::new(false),
            sleeping: watch::channel(false).0,
            checking: AtomicBool::new(false),
            monitor_error: AtomicBool::new(false),
            last: Mutex::new(None),
            pause: Mutex::new(None),
            traffic: Default::default(),
            traffic_change: Notify::new(),
        }
    }
}
impl Network {
    pub fn busy(&self) -> bool {
        self.pending.lock().is_some()
    }
    fn snapshot(&self) -> Value {
        self.tx.borrow().clone()
    }
    fn publish(&self, mut data: Value) {
        data["pause"] = self.pause_value();
        data["trafficMonitor"] = self.traffic.lock().view();
        data["checking"] = self.checking.load(Ordering::Acquire).into();
        data["authenticating"] = self.pending.lock().is_some().into();
        let obj = data.as_object_mut().expect("network snapshot");
        obj.remove("lastLoginError");
        obj.remove("monitorError");
        obj.remove("lastLoginCode");
        if let Some(attempt) = self.attempt.lock().as_ref()
            && let Some(msg) = &attempt.message
        {
            data["lastLoginError"] = msg.clone().into();
            data["lastLoginCode"] = json!(attempt.code)
        }
        if self.monitor_error.load(Ordering::Acquire) {
            data["monitorError"] = "网络监控暂不可用".into()
        }
        self.tx.send_if_modified(|current| {
            if *current == data {
                false
            } else {
                *current = data;
                true
            }
        });
    }
    pub(crate) fn notify_state(&self) {
        self.publish(self.snapshot());
    }
    pub(crate) fn sleeping(&self) -> bool {
        *self.sleeping.borrow()
    }
    // System sleep is transient. It must not replace the user's pause preference,
    // reset failed credential backoff, or spend an authentication attempt.
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn set_sleeping(&self, asleep: bool) {
        if self.sleeping.send_if_modified(|old| {
            if *old == asleep {
                return false;
            }
            *old = asleep;
            true
        }) {
            self.revision.fetch_add(1, Ordering::AcqRel);
            if asleep {
                self.checking.store(false, Ordering::Release);
                self.traffic.lock().reset(false);
            }
            self.notify_state();
            self.traffic_change.notify_one();
            self.notify.notify_one();
        }
    }
    // Only wrap read-only probes. A login which temporarily changed system
    // network settings must finish its cleanup even when sleep interrupts it.
    async fn while_awake<F: Future>(&self, probe: F) -> Option<F::Output> {
        let mut power = self.sleeping.subscribe();
        if *power.borrow_and_update() {
            return None;
        }
        tokio::select! {
            biased;
            _ = power.changed() => None,
            result = probe => Some(result),
        }
    }
    pub(crate) fn change(&self) {
        if self.sleeping() {
            return;
        }
        self.revision.fetch_add(1, Ordering::AcqRel);
        self.notify.notify_one();
    }
    pub(crate) fn mark_check(&self) {
        if self.sleeping() {
            return;
        }
        if !self.checking.swap(true, Ordering::AcqRel) {
            self.publish(self.snapshot());
        }
        self.notify.notify_one();
    }
    fn record(&self, v: &Value) -> bool {
        let key = identity(v);
        let mut active = self.attempt.lock();
        if v["wifiConnected"] == false
            || (v["state"] == "online" && v["verification"] == "portal")
            || (key.is_none() && !v["ssid"].is_null())
            || key
                .as_ref()
                .is_some_and(|key| active.as_ref().is_some_and(|a| &a.key != key))
        {
            *active = None
        }
        if !self.monitoring.load(Ordering::Acquire)
            || v["configured"] != true
            || v["state"] != "captive"
            || self.paused(&string(&v["environment"]))
        {
            return false;
        }
        let Some(key) = key else { return false };
        let attempt = active.get_or_insert_with(|| Attempt {
            key,
            count: 0,
            blocked: false,
            after: Instant::now(),
            message: None,
            code: None,
        });
        if !attempt.ready() {
            return false;
        }
        attempt.count += 1;
        attempt.after = Instant::now() + Duration::from_secs(60);
        true
    }
}
pub fn credentials_changed(app: &App) {
    let n = &app.network;
    n.accounts.fetch_add(1, Ordering::AcqRel);
    n.attempt.lock().take();
    n.change();
}
async fn configured(app: &App) -> bool {
    if let Ok(name) = NetworkAccount.username(app)
        && !name.is_empty()
    {
        NetworkAccount.vault().has(&name).await.unwrap_or(false)
    } else {
        false
    }
}
async fn check(app: &App) {
    let n = &app.network;
    if n.pending.lock().is_some() {
        return;
    }
    n.checking.store(true, Ordering::Release);
    let rev = n.revision.load(Ordering::Acquire);
    n.publish(n.snapshot());
    let future = async {
        let configured = configured(app).await;
        portal::detect(configured, |v| {
            if n.revision.load(Ordering::Acquire) == rev {
                let mut old = n.snapshot();
                if old["state"] == "unknown" || (!v["ssid"].is_null() && v["ssid"] != old["ssid"]) {
                    n.publish(v)
                } else {
                    old["configured"] = configured.into();
                    n.publish(old)
                }
            }
        })
        .await
    };
    let result = timeout(Duration::from_secs(20), future)
        .await
        .unwrap_or_else(|_| Err(Error::new(504, "portal_timeout", "认证服务响应超时")));
    if rev != n.revision.load(Ordering::Acquire) {
        return;
    }
    n.checking.store(false, Ordering::Release);
    *n.last.lock() = Some(Instant::now());
    match result {
        Ok(data) => {
            let auto = n.record(&data);
            n.publish(data);
            if auto {
                let _ = run_login(app, true);
            }
        }
        Err(e) => {
            let mut data = n.snapshot();
            let issue = portal::diagnostic(&string(&data["environment"]), &e);
            data["error"] = issue["message"].clone();
            data["errorCode"] = issue["code"].clone();
            data["state"] = "unknown".into();
            n.publish(data)
        }
    }
}
async fn worker(app: App) {
    let n = &app.network;
    loop {
        let delay = n
            .attempt
            .lock()
            .as_ref()
            .filter(|a| !a.blocked && a.count < 3 && a.after > Instant::now())
            .map(|a| a.after.saturating_duration_since(Instant::now()));
        let expiry = n.pause.lock().and_then(|p| p.delay());
        let delay = delay
            .into_iter()
            .chain(expiry)
            .min()
            .filter(|_| !n.sleeping());
        tokio::select! {
            _=app.shutdown.cancelled()=>break,
            _=n.notify.notified()=>(),
            _=sleep(delay.unwrap_or(Duration::MAX)),if delay.is_some()=>()
        }
        if n.sleeping() {
            continue;
        }
        n.expire_pause(&app.db);
        tokio::select! {_=app.shutdown.cancelled()=>break,_=n.while_awake(check(&app))=>()}
    }
}
pub fn start(app: App, monitor: bool) {
    app.network.restore_pause(&app.db);
    traffic::restore(&app);
    app.network.notify_state();
    tokio::spawn(worker(app.clone()));
    tokio::spawn(traffic::worker(app.clone()));
    if !monitor {
        return;
    }
    app.network.monitoring.store(true, Ordering::Release);
    tokio::spawn(platform::watch(app.clone()));
    tokio::spawn(async move {
        if platform::restore_network().await.is_err() {
            app.network.monitor_error.store(true, Ordering::Release);
            app.network.notify_state();
        }
        app.network.mark_check();
    });
}
async fn status(
    State(s): State<App>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    let n = &s.network;
    let refresh = query.get("refresh").is_some_and(|v| v == "1")
        || (!n.monitoring.load(Ordering::Acquire)
            && n.last.lock().is_none_or(|t| t.elapsed().as_secs() > 10));
    if refresh && !n.checking.load(Ordering::Acquire) && n.pending.lock().is_none() {
        n.mark_check()
    }
    Json(n.snapshot())
}
async fn events(State(s): State<App>) -> impl IntoResponse {
    let stream = WatchStream::new(s.network.tx.subscribe())
        .map(|v| Ok::<_, Infallible>(Event::default().data(v.to_string())))
        .take_until(s.shutdown.clone().cancelled_owned());
    (
        [
            (header::CACHE_CONTROL, "no-cache, no-transform"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Sse::new(stream).keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        ),
    )
}
async fn authorize() -> Result<Json<Value>> {
    wifi::authorize()
        .await
        .map_err(|_| Error::new(502, "NETWORK_SERVICE_ERROR", "无法打开 Wi-Fi 名称授权工具"))?;
    Ok(Json(json!({"opened":true})))
}
async fn login(State(s): State<App>) -> Result<Json<Value>> {
    run_login(&s, false)
        .recv()
        .await
        .map(Json)
        .map_err(|_| Error::internal())
}
fn run_login(app: &App, automatic: bool) -> broadcast::Receiver<Value> {
    let n = &app.network;
    let mut pending = n.pending.lock();
    if let Some(tx) = pending.as_ref() {
        return tx.subscribe();
    }
    let (tx, rx) = broadcast::channel(1);
    *pending = Some(tx.clone());
    drop(pending);
    let generation = n.accounts.load(Ordering::Acquire);
    let rev = n.revision.fetch_add(1, Ordering::AcqRel) + 1;
    n.checking.store(false, Ordering::Release);
    let old = n.snapshot();
    n.publish(old.clone());
    let app = app.clone();
    tokio::spawn(async move {
        let key = identity(&old);
        let n = &app.network;
        let result = do_login(&app, automatic, key.as_deref())
            .await
            .unwrap_or_else(|e| portal::diagnostic(&string(&old["environment"]), &e));
        if generation == n.accounts.load(Ordering::Acquire) {
            if result["code"] == "auto_paused" {
                if let Some(attempt) = n.attempt.lock().as_mut() {
                    attempt.count = attempt.count.saturating_sub(1);
                    attempt.after = Instant::now();
                }
            } else if !result["success"].as_bool().unwrap_or_default() {
                if let Some(k) = key {
                    let mut a = n.attempt.lock();
                    a.get_or_insert_with(|| Attempt {
                        key: k,
                        count: 1,
                        after: Instant::now(),
                        blocked: false,
                        message: None,
                        code: None,
                    })
                    .fail(&result);
                }
            } else {
                n.attempt.lock().take();
            }
            if n.revision.load(Ordering::Acquire) == rev {
                let mut next = old;
                next["state"] = result["state"].clone();
                next["environment"] = result["environment"].clone();
                n.publish(next);
            }
        }
        n.pending.lock().take();
        n.mark_check();
        let _ = tx.send(result);
    });
    rx
}
async fn do_login(app: &App, automatic: bool, expected: Option<&str>) -> Result<Value> {
    let probe = portal::detect(false, |_| {});
    let mut v = if automatic {
        let Some(result) = app.network.while_awake(probe).await else {
            return Ok(failure("unknown", "auto_paused"));
        };
        result?
    } else {
        probe.await?
    };
    if !automatic && v["environment"] == "unknown" && wifi::connect_preferred().await? {
        v = portal::detect(false, |_| {}).await?
    }
    let env = string(&v["environment"]);
    if let Some(code) = v["errorCode"].as_str() {
        return Ok(result(&env, "unknown", false, &string(&v["error"]), code));
    }
    if v["state"] == "online" {
        return Ok(result(&env, "online", true, "已经联网，无需重复认证。", ""));
    }
    if v["state"] != "captive"
        || env == "unknown"
        || automatic && (identity(&v).as_deref() != expected || expected.is_none())
    {
        return Ok(failure(&env, "portal_not_found"));
    }
    // Changing a saved login cannot interleave with a portal submission or its retries.
    let _account = app.network_login.lock().await;
    let name = NetworkAccount.username(app)?;
    if name.is_empty() {
        return Ok(failure(&env, "setup_required"));
    }
    let Ok(pw) = NetworkAccount.vault().read(&name).await else {
        return Ok(failure(&env, "setup_required"));
    };
    if name != NetworkAccount.username(app)? || app.shutdown.is_cancelled() {
        return Ok(failure(&env, "request_failed"));
    }
    if automatic && app.network.paused(&env) {
        return Ok(failure(&env, "auto_paused"));
    }
    match portal::authenticate(&env, &name, &pw).await {
        Ok(v) => return Ok(v),
        Err(e) if e.code != "REMOTE_REQUEST_FAILED" => return Ok(portal::diagnostic(&env, &e)),
        Err(_) => (),
    }
    platform::retry_login(app, &env, &name, &pw, automatic).await
}
pub async fn shutdown(app: &App) {
    let receiver = app.network.pending.lock().as_ref().map(|tx| tx.subscribe());
    if let Some(mut rx) = receiver {
        let _ = rx.recv().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn captive() -> Value {
        json!({"wifiConnected":true,"state":"captive","configured":true,"environment":"campus","ssid":"bjut_wifi","verification":"portal"})
    }
    #[tokio::test]
    async fn system_sleep_stops_probes_and_suppresses_automatic_login() {
        let (_dir, app) = crate::tests::fixture();
        let n = &app.network;
        n.monitoring.store(true, Ordering::Release);
        n.publish(captive());
        n.mark_check();
        assert_eq!(n.snapshot()["checking"], true);
        let probe = n.while_awake(std::future::pending::<()>());
        tokio::pin!(probe);
        assert!(futures_util::poll!(&mut probe).is_pending());
        n.set_sleeping(true);
        assert_eq!(
            futures_util::poll!(&mut probe),
            std::task::Poll::Ready(None)
        );
        n.mark_check();
        assert_eq!(n.snapshot()["checking"], false);
        assert_eq!(n.snapshot()["state"], "captive");
        assert!(!n.record(&captive()));
        assert!(n.attempt.lock().is_none());
        assert!(
            n.while_awake(async { panic!("sleeping probe ran") })
                .await
                .is_none()
        );
        assert_eq!(
            do_login(&app, true, Some("campus")).await.unwrap()["code"],
            "auto_paused"
        );
        n.set_sleeping(false);
        assert_eq!(n.while_awake(async { 42 }).await, Some(42));
        assert!(n.record(&captive()));
    }
    #[test]
    fn authentication_backoff_is_scoped_to_the_active_wifi() {
        let n = Network::default();
        assert!(!n.record(&captive()));
        n.monitoring.store(true, Ordering::Release);
        assert!(n.record(&captive()));
        assert!(!n.record(&captive()));
        n.attempt
            .lock()
            .as_mut()
            .unwrap()
            .fail(&json!({"code":"credential_rejected","message":"账号错误"}));
        n.attempt.lock().as_mut().unwrap().after = Instant::now();
        assert!(!n.record(&captive()));
        assert!(!n.record(&json!({"wifiConnected":false})));
        assert!(n.attempt.lock().is_none());
        assert!(n.record(&captive()));
        let mut dorm = captive();
        dorm["ssid"] = "bjut-sushe-5G-test".into();
        dorm["environment"] = "dorm".into();
        assert!(n.record(&dorm));
        dorm["state"] = "online".into();
        assert!(!n.record(&dorm));
        assert!(n.attempt.lock().is_none());
        assert!(identity(&json!({"wifiConnected":true,"ssid":null,"environment":"campus","verification":"internet"})).is_none());
        assert_eq!(
            identity(&json!({"ssid":null,"environment":"campus","verification":"portal"}))
                .as_deref(),
            Some("campus")
        );
    }
    #[test]
    fn malformed_portal_results_are_not_interpreted_as_success() {
        assert_eq!(
            portal::jsonp(r#"callback({"result":1});"#).unwrap()["result"],
            1
        );
        for s in [
            "callback(1);alert(true)",
            "login",
            "<html>success</html>",
            "callback({}) extra",
        ] {
            assert!(portal::jsonp(s).is_err())
        }
    }
    #[tokio::test]
    async fn events_share_state_and_changed_credentials_unlock_retries() {
        let (_dir, app) = crate::tests::fixture();
        let n = &app.network;
        let mut rx = n.tx.subscribe();
        n.publish(captive());
        rx.changed().await.unwrap();
        assert_eq!(rx.borrow_and_update()["state"], "captive");
        n.publish(captive());
        assert!(!rx.has_changed().unwrap());
        n.monitoring.store(true, Ordering::Release);
        assert!(n.record(&captive()));
        credentials_changed(&app);
        assert!(n.attempt.lock().is_none());
        assert_eq!(n.accounts.load(Ordering::Acquire), 1);
    }
}
