mod billing;
mod devices;
mod message;
mod portal;
use crate::{App, Error, Result, Value, error::Input, json, now, platform};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use portal::Portal;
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
        .route("/api/mail/message", post(read))
        .route("/api/mail/open", post(open))
        .route("/api/mail/launch/{key}", get(launch))
        .route("/api/network/billing", post(bill))
        .route("/api/network/devices", post(devices::view))
        .route("/api/network/devices/disconnect", post(devices::disconnect))
        .route("/api/network/plans", post(billing::plans::view))
        .route("/api/network/plans/change", post(billing::plans::change))
}
#[derive(Default)]
pub struct Campus(parking_lot::Mutex<Option<Arc<Account>>>);
type Cache<T> = Mutex<Option<(Instant, T)>>;
#[derive(Default)]
struct Account {
    binding: String,
    servicing: Mutex<()>,
    name: String,
    portal: Cache<Portal>,
    inbox: Cache<Value>,
    bill: Cache<Value>,
    devices: Cache<Value>,
    self_service: Cache<Result<crate::webvpn::Client>>,
    links: parking_lot::Mutex<HashMap<String, (Instant, url::Url)>>,
}
impl Campus {
    pub fn clear(&self) {
        self.0.lock().take();
    }
    fn account(&self, app: &App) -> Result<Arc<Account>> {
        let name = app.db.username()?;
        if name.is_empty() {
            return Err(Error::missing());
        }
        let mut slot = self.0.lock();
        if let Some(a) = &*slot
            && a.name == name
        {
            return Ok(a.clone());
        }
        let next = Arc::new(Account {
            binding: uuid::Uuid::new_v4().to_string(),
            name,
            ..Default::default()
        });
        *slot = Some(next.clone());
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
        if app.db.username()? != self.name
            || !app
                .campus
                .0
                .lock()
                .as_ref()
                .is_some_and(|a| Arc::ptr_eq(a, self))
        {
            return Err(Error::missing());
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
        let mut entry = self.portal.lock().await;
        if let Some((at, p)) = &*entry
            && at.elapsed().as_secs() < 300
        {
            return Ok(p.clone());
        }
        self.check(s)?;
        let pw = platform::read(&self.name)
            .await
            .map_err(|_| Error::missing())?;
        self.check(s)?;
        let p = Portal::login(s, &self.name, &pw).await.map_err(report)?;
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
        let value = match p.mail().await {
            Ok(v) => v,
            Err(e) => {
                self.portal.lock().await.take();
                return Err(report(e));
            }
        };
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
            let (client, dashboard) = self.login_self_service(s, true).await?;
            billing::fetch(client, dashboard).await
        }
        .await;
        self.check(s)?;
        let vpn_error = primary
            .as_ref()
            .err()
            .filter(|e| e.code.starts_with("WEBVPN_"))
            .cloned();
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
            let fallback = async { self.portal(s).await?.balance().await }.await;
            match fallback {
                Ok(balance) => {
                    result["balance"] = balance;
                    result["source"] = "my".into();
                    result["checkedAt"] = now().into();
                    if result["subscriptions"].is_null() {
                        result["subscriptions"] = Value::Null;
                        if result["notice"].is_null() {
                            result["notice"] = vpn_error
                                .as_ref()
                                .map_or(notice, |e| e.message.as_str())
                                .into()
                        }
                    }
                }
                Err(e) => {
                    self.portal.lock().await.take();
                    if result["subscriptions"].is_null() && result["traffic"].is_null() {
                        return Err(vpn_error.unwrap_or_else(|| report(e)));
                    }
                }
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
    let force = refresh(&v)?;
    let a = s.campus.account(&s)?;
    let result = a.overview(&s, force).await?;
    a.check(&s)?;
    Ok(Json(result))
}
async fn bill(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let force = refresh(&v)?;
    let a = s.campus.account(&s)?;
    let _guard = a.servicing.lock().await;
    let result = a.billing(&s, force).await?;
    a.check(&s)?;
    Ok(Json(result))
}
pub async fn refresh_account(app: App, task: crate::scheduler::Task) -> Result<()> {
    use crate::scheduler::Task::*;
    match task {
        Mail => {
            let Json(value) = mail(State(app), Input(json!({"refresh":true}))).await?;
            if value["mailboxes"]
                .as_array()
                .is_none_or(|rows| rows.iter().any(|m| m["inbox"].is_null()))
            {
                return Err(unavailable());
            }
        }
        Billing => {
            let Json(value) = bill(State(app), Input(json!({"refresh":true}))).await?;
            if value["subscriptions"].is_null()
                || value["balance"].is_null()
                || !value["notice"].is_null()
            {
                return Err(unavailable());
            }
        }
        Devices => {
            let _ = devices::view(State(app), Input(json!({"refresh":true}))).await?;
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
async fn read(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let mailbox = item(&v, "mailboxId", 128)?;
    let id = item(&v, "messageId", 256)?;
    if v.as_object().is_none_or(|o| o.len() != 2) {
        return Err(invalid());
    }
    let a = s.campus.account(&s)?;
    let overview = a.overview(&s, false).await?;
    let unread = overview["mailboxes"]
        .as_array()
        .and_then(|boxes| boxes.iter().find(|b| b["id"] == mailbox))
        .and_then(|b| b["inbox"]["messages"].as_array())
        .and_then(|ms| ms.iter().find(|m| m["id"] == id))
        .and_then(|m| m["unread"].as_bool())
        .ok_or_else(|| Error::invalid("邮件列表已变化，请刷新邮箱后重试。"))?;
    let result = async {
        let portal = a.portal(&s).await?;
        let link = portal.link(mailbox).await?;
        a.check(&s)?;
        message::read(&link, id, unread, portal.mail_client()?).await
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
    let a = s.campus.account(&s)?;
    let target = match a.portal(&s).await?.browser_link(id).await {
        Ok(t) => t,
        Err(e) => {
            a.portal.lock().await.take();
            return Err(report(e));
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
        .account(&s)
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
    async fn links_are_short_lived_single_use_and_reset_on_account_change() {
        let (_root, app) = crate::tests::fixture();
        app.db.set("username", "demo").unwrap();
        let account = app.campus.account(&app).unwrap();
        let address =
            portal::trusted_link("https://mail.bjut.edu.cn/coremail/main.jsp?sid=test").unwrap();
        assert!(portal::trusted_link("https://other.invalid/coremail/main.jsp?sid=x").is_err());
        assert!(
            portal::trusted_link("https://mail.bjut.edu.cn/coremail/main.jsp?sid=x&extra=1")
                .is_err()
        );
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
        app.db.set("username", "other").unwrap();
        assert!(account.check(&app).is_err());
        assert_eq!(
            launch(State(app.clone()), Path("three".into()))
                .await
                .status(),
            410
        );
    }
}
