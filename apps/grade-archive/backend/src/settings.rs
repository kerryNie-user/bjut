use crate::{App, Error, Result, Value, academic, db, error::Input, json, platform};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post, put},
};
use std::sync::atomic::Ordering;
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/settings", get(settings).put(update))
        .route("/api/settings/sync", patch(sync))
        .route("/api/settings/weighted-only", patch(weighted))
        .route("/api/settings/local-domain", patch(local))
        .route("/api/settings/restart", post(restart))
        .route("/api/settings/credentials", put(credentials).delete(delete))
        .route("/api/setup", post(setup))
}
pub fn domain(raw: &str) -> Result<String> {
    let s = raw.trim().to_ascii_lowercase();
    let labels: Vec<_> = s.split('.').collect();
    if s.len() > 253
        || labels.len() < 2
        || labels
            .iter()
            .any(|v| !re!(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$").is_match(v))
        || s.bytes().all(|b| b.is_ascii_digit() || b == b'.')
    {
        return Err(Error::invalid("本地域名无效"));
    }
    Ok(s)
}
async fn settings(State(s): State<App>) -> Result<Json<Value>> {
    let name = s.db.username()?;
    let (accounts, has) = tokio::try_join!(crate::accounts::statuses(&s), async {
        if name.is_empty() {
            Ok(false)
        } else {
            platform::has(&name).await
        }
    })?;
    if name != s.db.username()? {
        return Err(Error::conflict("账号已更新，请刷新设置"));
    }
    Ok(Json(
        json!({"username":name,"hasPassword":has,"accounts":accounts,"syncTime":s.db.setting("sync_time","08:30")?,"baseUrl":s.db.base()?,
        "weightedOnly":s.db.setting("weighted_only","0")?=="1","localDomain":s.db.setting("local_domain","bjut.com")?}),
    ))
}
fn validate(v: &Value) -> Result<(&str, &str)> {
    let name = v["username"].as_str().unwrap_or_default().trim();
    let password = v["password"].as_str().unwrap_or_default();
    if v.as_object().is_none_or(|o| o.len() != 2) || name.is_empty() || password.is_empty() {
        return Err(Error::invalid("请输入教务账号和密码"));
    }
    Ok((name, password))
}
fn changed(s: &App) {
    s.webvpn.account_changed();
    s.academics.credentials_changed();
    s.reschedule.notify_one();
    s.campus.clear();
}
async fn setup(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    let (n, p) = validate(&v)?;
    academic::initialize(&s, n, p).await?;
    changed(&s);
    Ok(StatusCode::NO_CONTENT)
}
async fn credentials(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    let (n, p) = validate(&v)?;
    let _lock = s.account.lock().await;
    platform::save(n, p).await?;
    s.db.set("username", n)?;
    s.db.set("login_revision", &uuid::Uuid::new_v4().to_string())?;
    changed(&s);
    Ok(StatusCode::NO_CONTENT)
}
async fn delete(State(s): State<App>) -> Result<StatusCode> {
    let _lock = s.account.lock().await;
    let name = s.db.username()?;
    if !name.is_empty() {
        if platform::Vault::WebVpn.has(&name).await? {
            platform::Vault::WebVpn.delete(&name).await?;
        }
        platform::delete(&name).await?
    }
    s.db.set("username", "")?;
    changed(&s);
    Ok(StatusCode::NO_CONTENT)
}
fn flag(v: &Value) -> Result<&'static str> {
    match v["weightedOnly"].as_bool() {
        Some(true) => Ok("1"),
        Some(false) => Ok("0"),
        None => Err(Error::invalid("显示设置无效")),
    }
}
async fn store(s: &App, v: &Value, full: bool) -> Result<StatusCode> {
    let time = v["syncTime"].as_str().unwrap_or_default();
    let base = v["baseUrl"].as_str().unwrap_or_default();
    if !re!(r"^([01][0-9]|2[0-3]):[0-5][0-9]$").is_match(time) {
        return Err(Error::invalid("同步时间必须使用 HH:mm 格式"));
    }
    if !base.starts_with("https://")
        || !url::Url::parse(base)
            .is_ok_and(|u| u.has_host() && u.username().is_empty() && u.password().is_none())
    {
        return Err(Error::invalid("教务地址必须使用 HTTPS"));
    }
    let _account = s.account.lock().await;
    let changed = s.db.base()?.trim_end_matches('/') != base.trim_end_matches('/');
    let mut db = s.db.lock();
    let tx = db.transaction()?;
    db::set(&tx, "sync_time", time)?;
    db::set(&tx, "base_url", base)?;
    if full {
        db::set(&tx, "weighted_only", flag(v)?)?
    }
    tx.commit()?;
    drop(db);
    if changed {
        s.academics.credentials_changed();
    }
    s.reschedule.notify_one();
    Ok(StatusCode::NO_CONTENT)
}
async fn update(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    store(&s, &v, true).await
}
async fn sync(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    store(&s, &v, false).await
}
async fn weighted(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    s.db.set("weighted_only", flag(&v)?)?;
    Ok(StatusCode::NO_CONTENT)
}
async fn local(State(s): State<App>, Input(v): Input) -> Result<StatusCode> {
    s.db.set(
        "local_domain",
        &domain(v["localDomain"].as_str().unwrap_or_default())?,
    )?;
    Ok(StatusCode::NO_CONTENT)
}
async fn restart(State(s): State<App>) -> Result<(StatusCode, Json<Value>)> {
    let local = domain(&s.db.setting("local_domain", "bjut.com")?)?;
    if s.restarting.swap(true, Ordering::AcqRel) {
        return Err(Error::new(
            409,
            "SERVICE_RESTART_PENDING",
            "成绩服务正在重启，请稍后再试",
        ));
    }
    let result = platform::restart(&local).await;
    let wait = result.is_ok();
    tokio::spawn(async move {
        if wait {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await
        }
        s.restarting.store(false, Ordering::Release);
    });
    result?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"localDomain":local,"url":format!("http://{local}")})),
    ))
}
