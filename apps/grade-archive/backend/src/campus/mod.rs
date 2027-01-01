mod attachments;
mod contacts;
mod devices;
#[cfg(test)]
mod message;
mod outgoing;
mod plans;
use crate::{App, Error, Result, Value, accounts::Service, error::Input, json, now};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use bjut_sdk::my::MySession as Portal;
use bjut_sdk::my::mail;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

fn unavailable() -> Error {
    Error::new(
        502,
        "CAMPUS_UNAVAILABLE",
        "校园服务暂时不可用，请确认校园网连接后刷新。",
    )
}
fn report(e: Error) -> Error {
    match e.code {
        code if code.starts_with("WEBVPN_") => e,
        "MISSING_CREDENTIALS"
        | "AUTHENTICATION_FAILED"
        | "CREDENTIAL_STORE_ERROR"
        | "CAMPUS_UNAVAILABLE"
        | "INVALID_REQUEST" => e,
        _ => unavailable(),
    }
}
fn invalid() -> Error {
    Error::invalid("校园服务请求参数无效")
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/mail", post(mail))
        .route("/api/mail/contact-name", post(contacts::save))
        .route("/api/mail/message", post(read))
        .route("/api/mail/attachment", post(attachments::download))
        .route("/api/mail/sent", post(sent))
        .route("/api/mail/history", post(history))
        .route(
            "/api/mail/send",
            post(outgoing::send).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/api/mail/open", post(open))
        .route("/api/mail/launch/{key}", get(launch))
        .route("/api/network/billing", post(bill))
        .route("/api/network/devices", post(devices::view))
        .route("/api/network/devices/disconnect", post(devices::disconnect))
        .route("/api/network/plans", post(plans::view))
        .route("/api/network/plans/change", post(plans::change))
}
#[derive(Default)]
pub struct Campus(parking_lot::Mutex<HashMap<Service, Arc<Account>>>);
type Cache<T> = Mutex<Option<(Instant, T)>>;
struct Account {
    network_revision: u64,
    service: Service,
    scope: bjut_sdk::network::AccountScope,
    servicing: Mutex<()>,
    name: String,
    portal: Cache<Portal>,
    inbox: Cache<Value>,
    bill: Cache<Value>,
    devices: Cache<Value>,
    self_service: Cache<Result<bjut_sdk::network::NetworkSession>>,
    links: parking_lot::Mutex<HashMap<String, (Instant, url::Url)>>,
}
impl Campus {
    pub fn clear(&self) {
        for (_, account) in self.0.lock().drain() {
            account.scope.revoke();
        }
    }
    pub fn invalidate(&self, service: Service) {
        if let Some(account) = self.0.lock().remove(&service) {
            account.scope.revoke();
        }
    }
    fn account(&self, app: &App, service: Service) -> Result<Arc<Account>> {
        let name = service.username(app)?;
        if name.is_empty() {
            return Err(service.missing());
        }
        let mut slots = self.0.lock();
        let network_revision = app.network.revision();
        if let Some(a) = slots.get(&service)
            && a.name == name
            && a.network_revision == network_revision
        {
            return Ok(a.clone());
        }
        let next = Arc::new(Account {
            network_revision,
            scope: Default::default(),
            service,
            name,
            servicing: Mutex::default(),
            portal: Mutex::default(),
            inbox: Mutex::default(),
            bill: Mutex::default(),
            devices: Mutex::default(),
            self_service: Mutex::default(),
            links: Default::default(),
        });
        if let Some(old) = slots.insert(service, next.clone()) {
            old.scope.revoke();
        }
        Ok(next)
    }
}
#[derive(Clone, Copy)]
enum Item {
    Portal,
    Inbox,
    Bill,
    Devices,
    SelfService,
}
impl Account {
    fn check(self: &Arc<Self>, app: &App) -> Result<()> {
        if self.network_revision != app.network.revision() {
            return Err(crate::transport::campus::changed().into());
        }
        if self.service.username(app)? != self.name
            || !app
                .campus
                .0
                .lock()
                .get(&self.service)
                .is_some_and(|a| Arc::ptr_eq(a, self))
        {
            return Err(self.service.missing());
        }
        Ok(())
    }
    fn expire(self: &Arc<Self>, kind: Item, stamp: Instant) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(if matches!(kind, Item::Portal) {
                300
            } else {
                60
            }))
            .await;
            if let Some(a) = weak.upgrade() {
                async fn evict<T>(cache: &Cache<T>, stamp: Instant) {
                    let mut entry = cache.lock().await;
                    if entry.as_ref().is_some_and(|(at, _)| *at == stamp) {
                        entry.take();
                    }
                }
                match kind {
                    Item::Portal => evict(&a.portal, stamp).await,
                    Item::Inbox => evict(&a.inbox, stamp).await,
                    Item::Bill => evict(&a.bill, stamp).await,
                    Item::Devices => evict(&a.devices, stamp).await,
                    Item::SelfService => evict(&a.self_service, stamp).await,
                }
            }
        });
    }
    async fn portal(self: &Arc<Self>, s: &App) -> Result<Portal> {
        if self.service != Service::My {
            return Err(Error::internal());
        }
        let mut entry = self.portal.lock().await;
        if let Some((at, p)) = &*entry
            && at.elapsed().as_secs() < 300
        {
            return Ok(p.clone());
        }
        self.check(s)?;
        let pw = Service::My
            .vault()
            .read(&self.name)
            .await
            .map_err(|_| Service::My.missing())?;
        self.check(s)?;
        let owner = s.db.username()?;
        let client = crate::webvpn::sdk(s, &owner, crate::transport::campus::SCHOOL)?;
        let p = client
            .my()
            .login(bjut_sdk::Credentials::new(&self.name, &pw))
            .await
            .map_err(|e| report(e.into()))?;
        self.check(s)?;
        let at = Instant::now();
        *entry = Some((at, p.clone()));
        self.expire(Item::Portal, at);
        Ok(p)
    }
    async fn overview(self: &Arc<Self>, s: &App, refresh: bool) -> Result<Value> {
        let start = Instant::now();
        let mut entry = self.inbox.lock().await;
        if let Some((at, v)) = &*entry
            && at.elapsed().as_secs() < 60
            && (!refresh || *at >= start)
        {
            return Ok(v.clone());
        }
        let p = self.portal(s).await?;
        let boxes = match p.inbox().await {
            Ok(boxes) => boxes,
            Err(e) => {
                self.portal.lock().await.take();
                return Err(report(e.into()));
            }
        };
        let mut total = 0usize;
        let mut rows = Vec::new();
        for entry in boxes {
            total = total
                .checked_add(entry.info.unread)
                .ok_or_else(unavailable)?;
            let mut row = json!(entry.info);
            match entry.inbox {
                Ok(page) => row["inbox"] = json!(page),
                Err(_) => row["notice"] = "暂时无法读取最近来信，可进入邮箱查看。".into(),
            }
            rows.push(row);
        }
        let value = json!({"checkedAt":now(),"unread":total,"mailboxes":rows});
        self.check(s)?;
        let at = Instant::now();
        *entry = Some((at, value.clone()));
        self.expire(Item::Inbox, at);
        Ok(value)
    }
    async fn billing(self: &Arc<Self>, s: &App, refresh: bool) -> Result<Value> {
        let start = Instant::now();
        let mut entry = self.bill.lock().await;
        if let Some((at, v)) = &*entry
            && at.elapsed().as_secs() < 60
            && (!refresh || *at >= start)
        {
            return Ok(v.clone());
        }
        let primary = async {
            let session = self.login_self_service(s, true).await?;
            let mut data = json!(session.billing().await?);
            data["source"] = "jfself".into();
            data["checkedAt"] = now().into();
            Ok::<_, Error>(data)
        }
        .await;
        self.check(s)?;
        let primary_error = primary.as_ref().err().cloned();
        let notice = if primary
            .as_ref()
            .is_err_and(|e| e.code == "AUTHENTICATION_FAILED")
        {
            "JFSELF 登录未通过，请前往自助服务完成验证后再查询订购项目。"
        } else {
            "暂时无法从 JFSELF 读取已订购项目，请稍后刷新或前往自助服务查看。"
        };
        let mut result = primary.unwrap_or_default();
        if result["balance"].is_null() {
            // A MY balance may supplement the network dashboard only for the same ID.
            // Never pass network credentials to CAS, or combine two people's balances.
            let fallback = async {
                let my = s.campus.account(s, Service::My)?;
                if my.name != self.name {
                    return Err(unavailable());
                }
                let balance = my.portal(s).await?.balance().await;
                my.check(s)?;
                if balance.is_err() {
                    my.portal.lock().await.take();
                }
                balance.map(Value::Number).map_err(Into::into)
            }
            .await;
            if let Ok(balance) = fallback {
                result["balance"] = balance;
                result["source"] = "my".into();
                result["checkedAt"] = now().into();
                if result["subscriptions"].is_null() && result["notice"].is_null() {
                    result["notice"] = primary_error
                        .as_ref()
                        .filter(|e| e.code.starts_with("WEBVPN_"))
                        .map_or(notice, |e| e.message.as_str())
                        .into();
                }
            } else if result["subscriptions"].is_null() && result["traffic"].is_null() {
                return Err(primary_error.map(report).unwrap_or_else(unavailable));
            }
        }
        self.check(s)?;
        let at = Instant::now();
        *entry = Some((at, result.clone()));
        self.expire(Item::Bill, at);
        Ok(result)
    }
}
fn refresh(v: &Value) -> Result<bool> {
    if v.is_null() {
        return Ok(false);
    }
    let map = v.as_object().ok_or_else(invalid)?;
    if map.keys().any(|k| k != "refresh") {
        return Err(invalid());
    }
    map.get("refresh")
        .map(|b| b.as_bool().ok_or_else(invalid))
        .unwrap_or(Ok(false))
}
fn item<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|t| !t.is_empty() && t.encode_utf16().count() <= max)
        .ok_or_else(invalid)
}
async fn mail(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    load_mail(s, refresh(&v)?).await.map(Json)
}
async fn load_mail(s: App, force: bool) -> Result<Value> {
    let a = s.campus.account(&s, Service::My)?;
    let mut result = a.overview(&s, force).await?;
    contacts::attach(&s, &a.name, &mut result)?;
    a.check(&s)?;
    Ok(result)
}
async fn bill(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    load_bill(s, refresh(&v)?).await.map(Json)
}
async fn load_bill(s: App, force: bool) -> Result<Value> {
    let a = s.campus.account(&s, Service::Network)?;
    let _guard = a.servicing.lock().await;
    let result = a.billing(&s, force).await?;
    a.check(&s)?;
    Ok(result)
}
pub async fn refresh_account(app: App, task: crate::scheduler::Task) -> Result<()> {
    use crate::scheduler::Task::*;
    match task {
        Mail => {
            let value = load_mail(app, true).await?;
            if value["mailboxes"]
                .as_array()
                .is_none_or(|rows| rows.iter().any(|m| m["inbox"].is_null()))
            {
                return Err(unavailable());
            }
        }
        Billing => {
            let value = load_bill(app, true).await?;
            if value["subscriptions"].is_null()
                || value["balance"].is_null()
                || !value["notice"].is_null()
            {
                return Err(unavailable());
            }
        }
        Devices => {
            devices::load(&app, true).await?;
        }
        _ => return Err(Error::internal()),
    }
    Ok(())
}
fn acknowledge(v: &mut Value, mailbox: &str, id: &str) {
    let Some(boxes) = v["mailboxes"].as_array_mut() else {
        return;
    };
    for b in boxes.iter_mut().filter(|b| b["id"] == mailbox) {
        if let Some(m) = b["inbox"]["messages"]
            .as_array_mut()
            .and_then(|ms| ms.iter_mut().find(|m| m["id"] == id && m["unread"] == true))
        {
            m["unread"] = false.into();
            b["unread"] = b["unread"]
                .as_u64()
                .unwrap_or_default()
                .saturating_sub(1)
                .into();
        }
    }
    v["unread"] = boxes
        .iter()
        .filter_map(|b| b["unread"].as_u64())
        .sum::<u64>()
        .into();
}
async fn sent(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let mailbox = item(&v, "mailboxId", 128)?;
    if v.as_object().is_none_or(|o| o.len() != 1) {
        return Err(invalid());
    }
    folder_page(&s, mailbox, true, 0, None).await.map(Json)
}

fn page_start(value: &Value) -> Result<u32> {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|&n| mail::valid_offset(n))
        .ok_or_else(invalid)
}

async fn history(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let mailbox = item(&v, "mailboxId", 128)?;
    let start = page_start(&v["start"])?;
    let sent = match v["folder"].as_str() {
        Some("inbox") => false,
        Some("sent") => true,
        _ => return Err(invalid()),
    };
    if v.as_object().is_none_or(|o| o.len() != 3) {
        return Err(invalid());
    }
    folder_page(&s, mailbox, sent, start, None).await.map(Json)
}

// A page offset is only a hint. Check membership in this account and folder
// before fetching a body, marking it read or initializing a reply.
fn listed_unread(folder: &Value, id: &str) -> Result<bool> {
    folder["messages"]
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == id))
        .and_then(|row| row["unread"].as_bool())
        .ok_or_else(|| Error::invalid("邮件列表已变化，请刷新邮箱后重试。"))
}

async fn folder_page(
    s: &App,
    mailbox: &str,
    sent: bool,
    start: u32,
    id: Option<&str>,
) -> Result<Value> {
    let a = s.campus.account(s, Service::My)?;
    let portal = a.portal(s).await.map_err(report)?;
    let mailbox = portal.mail(mailbox).await.map_err(|e| report(e.into()))?;
    a.check(s)?;
    let page = if sent {
        mailbox.sent(start).await
    } else {
        mailbox.inbox(start).await
    }
    .map_err(|e| report(e.into()))?;
    let mut data = json!(page);
    if let Some(id) = id {
        a.check(s)?;
        data = json!(mailbox.read(&page, id, true).await?);
        if data["readSynced"] == true {
            // The first page only knows the mailbox-wide unread total.
            a.inbox.lock().await.take();
        }
    }
    a.check(s)?;
    Ok(data)
}
async fn read(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let mailbox = item(&v, "mailboxId", 128)?;
    let id = item(&v, "messageId", 256)?;
    if v.as_object().is_none_or(|o| {
        o.keys()
            .any(|key| !matches!(key.as_str(), "mailboxId" | "messageId" | "folder" | "start"))
    }) {
        return Err(invalid());
    }
    let start = v.get("start").map(page_start).transpose()?.unwrap_or(0);
    if let Some(folder) = v.get("folder") {
        if folder != "sent" {
            return Err(invalid());
        }
        return folder_page(&s, mailbox, true, start, Some(id))
            .await
            .map(Json);
    }
    if start > 0 {
        return folder_page(&s, mailbox, false, start, Some(id))
            .await
            .map(Json);
    }
    let a = s.campus.account(&s, Service::My)?;
    let overview = a.overview(&s, false).await?;
    let inbox = overview["mailboxes"]
        .as_array()
        .and_then(|boxes| boxes.iter().find(|b| b["id"] == mailbox))
        .ok_or_else(|| Error::invalid("邮件列表已变化，请刷新邮箱后重试。"))?;
    let unread = listed_unread(&inbox["inbox"], id)?;
    let result = async {
        let portal = a.portal(&s).await?;
        let mailbox = portal.mail(mailbox).await?;
        a.check(&s)?;
        let page = mailbox.inbox(0).await?;
        a.check(&s)?;
        Ok::<_, Error>(json!(mailbox.read(&page, id, unread).await?))
    }
    .await;
    a.check(&s)?;
    let body = match result {
        Ok(body) => body,
        Err(e) => {
            a.portal.lock().await.take();
            return Err(report(e));
        }
    };
    if body["readSynced"] == true
        && let Some((_, cache)) = a.inbox.lock().await.as_mut()
    {
        acknowledge(cache, mailbox, id)
    }
    Ok(Json(body))
}
async fn open(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let id = item(&v, "id", 128)?;
    if v.as_object().is_none_or(|o| o.len() != 1) {
        return Err(invalid());
    }
    let a = s.campus.account(&s, Service::My)?;
    let target = match a
        .portal(&s)
        .await?
        .mail(id)
        .await
        .and_then(mail::Mailbox::into_browser_url)
    {
        Ok(t) => t,
        Err(e) => {
            a.portal.lock().await.take();
            return Err(report(e.into()));
        }
    };
    a.check(&s)?;
    let key = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 24]>());
    let path = format!("/api/mail/launch/{key}");
    a.links.lock().insert(key.clone(), (Instant::now(), target));
    let weak = Arc::downgrade(&a);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        if let Some(a) = weak.upgrade() {
            a.links.lock().remove(&key);
        }
    });
    Ok(Json(json!({"path":path})))
}
async fn launch(State(s): State<App>, Path(key): Path<String>) -> Response {
    let url = s
        .campus
        .account(&s, Service::My)
        .ok()
        .and_then(|a| a.links.lock().remove(&key))
        .filter(|(at, _)| at.elapsed().as_secs() < 30);
    let mut response = if let Some((_, url)) = url {
        (StatusCode::FOUND, [(header::LOCATION, url.to_string())]).into_response()
    } else {
        (StatusCode::GONE, "入口已过期，请回到 MY 邮箱重新打开。").into_response()
    };
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn scheduled_and_http_device_queries_share_account_and_cache_rules() {
        use crate::scheduler::Task;
        let (_dir, app) = crate::tests::fixture();
        let uri = "/api/network/devices";
        let job = || refresh_account(app.clone(), Task::Devices);
        let error = job().await.unwrap_err();
        assert_eq!(error.code, "MISSING_CREDENTIALS");
        let (status, data) = crate::tests::call(&app, uri, "POST", json!({})).await;
        assert_eq!(status, error.status.as_u16());
        assert_eq!(data["code"], error.code);

        app.db.set("network_username", "demo").unwrap();
        let account = app.campus.account(&app, Service::Network).unwrap();
        let data = json!({"devices":[], "checkedAt":"synthetic"});
        *account.devices.lock().await = Some((Instant::now(), data.clone()));
        *account.self_service.lock().await = Some((Instant::now(), Err(unavailable())));
        assert_eq!(devices::load(&app, false).await.unwrap(), data);
        assert_eq!(
            crate::tests::call(&app, uri, "POST", json!({})).await,
            (200, data)
        );
        // Scheduled reads bypass the page cache, just like an explicit refresh.
        let err = job().await.unwrap_err();
        let (code, body) = crate::tests::call(&app, uri, "POST", json!({"refresh":true})).await;
        assert_eq!(err.code, "CAMPUS_UNAVAILABLE");
        assert_eq!(code, err.status.as_u16());
        assert_eq!(body["code"], err.code);
    }

    #[tokio::test]
    async fn history_is_bound_to_one_folder_and_rejects_invalid_page_hints() {
        let (_dir, app) = crate::tests::fixture();
        let page = json!({"messages":[{"id":"old","unread":true},{"id":"seen","unread":false}]});
        assert!(listed_unread(&page, "old").unwrap());
        assert!(!listed_unread(&page, "seen").unwrap());
        assert!(listed_unread(&page, "outside").is_err());
        for bad in [
            json!(0),
            json!(-1),
            json!(1.25),
            json!("2"),
            json!(u32::MAX),
            Value::Null,
        ] {
            assert!(page_start(&bad).is_err());
        }
        for (path, data) in [
            (
                "/api/mail/history",
                json!({"mailboxId":"a","start":20,"folder":"trash"}),
            ),
            (
                "/api/mail/history",
                json!({"mailboxId":"a","start":20,"folder":"sent","url":"private"}),
            ),
            (
                "/api/mail/history",
                json!({"mailboxId":"a","folder":"inbox"}),
            ),
            (
                "/api/mail/message",
                json!({"mailboxId":"a","messageId":"m","start":0}),
            ),
            (
                "/api/mail/message",
                json!({"mailboxId":"a","messageId":"m","folder":"other","start":20}),
            ),
        ] {
            let (code, error) = crate::tests::call(&app, path, "POST", data).await;
            assert_eq!(code, 400);
            assert_eq!(error["code"], "INVALID_REQUEST");
        }
        for folder in ["inbox", "sent"] {
            let data = json!({"mailboxId":"a","start":20,"folder":folder});
            let (_, err) = crate::tests::call(&app, "/api/mail/history", "POST", data).await;
            assert_eq!(err["code"], "MISSING_CREDENTIALS");
        }
    }

    #[test]
    fn acknowledgement_is_idempotent_and_mailbox_scoped() {
        let mut v = json!({"unread":2,"mailboxes":[{"id":"a","unread":1,"inbox":{"messages":[{"id":"m","unread":true}]}},{"id":"b","unread":1,"inbox":{"messages":[{"id":"m","unread":true}]}}]});
        for _ in 0..2 {
            acknowledge(&mut v, "a", "m");
        }
        assert_eq!(v["unread"], 1);
        assert_eq!(v["mailboxes"][0]["unread"], 0);
        assert_eq!(v["mailboxes"][1]["inbox"]["messages"][0]["unread"], true);
    }
    #[tokio::test]
    async fn same_name_uses_distinct_sessions_and_invalidates_only_the_changed_service() {
        let (_root, app) = crate::tests::fixture();
        app.db.set("my_username", "demo").unwrap();
        app.db.set("network_username", "demo").unwrap();
        let my = app.campus.account(&app, Service::My).unwrap();
        let net = app.campus.account(&app, Service::Network).unwrap();
        assert!(!Arc::ptr_eq(&my, &net));
        app.campus.invalidate(Service::My);
        assert!(my.check(&app).is_err());
        net.check(&app).unwrap();
        let next = app.campus.account(&app, Service::My).unwrap();
        assert!(my.scope.is_revoked());
        assert!(!net.scope.is_revoked() && !next.scope.is_revoked());
        app.campus.invalidate(Service::Network);
        assert!(net.check(&app).is_err());
        next.check(&app).unwrap();
        app.network.mark_check();
        assert!(Arc::ptr_eq(
            &next,
            &app.campus.account(&app, Service::My).unwrap()
        ));
        app.network.change();
        assert_eq!(next.check(&app).unwrap_err().code, "NETWORK_CHANGED");
        assert!(!Arc::ptr_eq(
            &next,
            &app.campus.account(&app, Service::My).unwrap()
        ));
    }
    #[tokio::test]
    async fn links_are_short_lived_single_use_and_reset_on_account_change() {
        let (_root, app) = crate::tests::fixture();
        app.db.set("my_username", "demo").unwrap();
        let account = app.campus.account(&app, Service::My).unwrap();
        let address =
            url::Url::parse("https://mail.bjut.edu.cn/coremail/main.jsp?sid=test").unwrap();
        account
            .links
            .lock()
            .insert("one".into(), (Instant::now(), address.clone()));
        assert_eq!(
            launch(State(app.clone()), Path("one".into()))
                .await
                .status(),
            302
        );
        assert_eq!(
            launch(State(app.clone()), Path("one".into()))
                .await
                .status(),
            410
        );
        account.links.lock().insert(
            "two".into(),
            (Instant::now() - Duration::from_secs(35), address.clone()),
        );
        assert_eq!(
            launch(State(app.clone()), Path("two".into()))
                .await
                .status(),
            410
        );
        account
            .links
            .lock()
            .insert("three".into(), (Instant::now(), address));
        app.db.set("my_username", "other").unwrap();
        assert!(account.check(&app).is_err());
        assert_eq!(
            launch(State(app.clone()), Path("three".into()))
                .await
                .status(),
            410
        );
    }
}
