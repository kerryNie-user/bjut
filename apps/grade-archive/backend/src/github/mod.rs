mod client;
#[cfg(test)]
mod tests;

use crate::{App, Error, Result, Value, error::Input, json, platform::Vault};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use client::Client;
use rusqlite::{OptionalExtension, params};
use std::time::Duration;
use zeroize::Zeroizing;

const INTERVAL: i64 = 12 * 60 * 60;
const LIMIT: i64 = 30;

#[derive(Default)]
pub struct Service {
    gate: tokio::sync::Mutex<()>,
    wake: tokio::sync::Notify,
}

struct Link {
    id: i64,
    login: String,
    key: Option<String>,
    starred: bool,
}

struct Wish {
    id: String,
    title: String,
    text: String,
    attempted: bool,
    created: i64,
}

pub fn routes() -> Router<App> {
    Router::new()
        .route(
            "/api/github",
            get(|State(app): State<App>| async move { snapshot(&app, &owner(&app)?) }),
        )
        .route("/api/github/link", post(connect))
        .route("/api/github/unlink", post(disconnect))
        .route("/api/github/wish", post(wish))
        .route("/api/github/retry", post(retry))
        .route("/api/github/discard", post(discard))
        .route("/api/github/star", post(star))
}
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn owner(app: &App) -> Result<String> {
    Ok(crate::digest(format!("github:{}", app.db.username()?)))
}
fn same(app: &App, account: &str) -> Result<()> {
    if owner(app)? == account {
        Ok(())
    } else {
        Err(Error::conflict("本机账号已变化，请刷新重试"))
    }
}
fn invalid() -> Error {
    Error::invalid("请检查许愿内容")
}
fn linked(app: &App, user: &str) -> Result<Option<Link>> {
    Ok(app
        .db
        .lock()
        .query_row(
            "SELECT github_id,login,vault_key,starred FROM github_links WHERE owner=?",
            [user],
            |r| {
                Ok(Link {
                    id: r.get(0)?,
                    login: r.get(1)?,
                    key: r.get(2)?,
                    starred: r.get(3)?,
                })
            },
        )
        .optional()?)
}

fn snapshot(app: &App, user: &str) -> Result<Json<Value>> {
    same(app, user)?;
    let link = linked(app, user)?;
    let id = link.as_ref().map_or(0, |l| l.id);
    let db = app.db.lock();
    let queue = crate::db::rows(
        &db,
        "SELECT id,title,body,retry_at AS retryAt,github_id=0 AS draft FROM github_wishes
         WHERE owner=? AND issue IS NULL AND github_id IN (0,?) ORDER BY created_at,rowid",
        params![user, id],
    )?;
    let latest: Option<i64> = db.query_row(
        "SELECT issue FROM github_wishes WHERE owner=? AND github_id=? AND issue IS NOT NULL ORDER BY delivered_at DESC,rowid DESC LIMIT 1",
        params![user,id], |r|r.get(0)).optional()?;
    Ok(Json(
        json!({"login":link.as_ref().map(|l|&l.login),"starred":link.as_ref().is_some_and(|l|l.starred),
        "cli":client::cli().is_some(),"pending":queue,"latest":latest}),
    ))
}

async fn access(link: &Link) -> Result<Client> {
    Ok(if let Some(key) = &link.key {
        Client::Token(Vault::Github.read(key).await?)
    } else {
        Client::Cli
    })
}
async fn identify(app: &App, user: &str, link: &Link, client: &Client) -> Result<String> {
    let (id, login) = client.identity().await?;
    same(app, user)?;
    if id != link.id {
        return Err(Error::conflict("GitHub 账号已变化，请重新连接原账号"));
    }
    Ok(login)
}
fn confirmed(body: &Value) -> Result<()> {
    if body["confirm"] != true {
        return Err(Error::invalid("请确认操作"));
    }
    Ok(())
}
async fn connect(State(app): State<App>, Input(mut v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    if linked(&app, &user)?.is_some() {
        return Err(Error::conflict("已连接 GitHub，请先断开"));
    }
    let client = match v["method"].as_str() {
        Some("cli") if client::cli().is_some() => Client::Cli,
        Some("token") => {
            let Value::String(raw) = v["token"].take() else {
                return Err(invalid());
            };
            let token = Zeroizing::new(raw);
            if !re!(r"^[A-Za-z0-9_.-]{20,255}$").is_match(&token) {
                return Err(Error::invalid("GitHub 令牌格式无效"));
            }
            Client::Token(token)
        }
        _ => return Err(Error::invalid("请选择 GitHub 连接方式")),
    };
    let (id, login) = client.identity().await?;
    let starred = client.starred().await?;
    same(&app, &user)?;
    let key = if let Client::Token(token) = &client {
        let key = uuid::Uuid::new_v4().to_string();
        Vault::Github.save(&key, token).await?;
        Some(key)
    } else {
        None
    };
    let saved = same(&app, &user).and_then(|_| {
        app.db.lock().execute(
            "INSERT INTO github_links(owner,github_id,login,vault_key,starred) VALUES(?,?,?,?,?)",
            params![user, id, login, key, starred],
        )?;
        Ok(())
    });
    if let Err(e) = saved {
        if let Some(key) = key {
            let _ = Vault::Github.delete(&key).await;
        }
        return Err(e);
    }
    app.github.wake.notify_one();
    snapshot(&app, &user)
}
async fn disconnect(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    if let Some(link) = linked(&app, &user)? {
        if v["login"] != link.login {
            return Err(Error::conflict("GitHub 账号已变化，请刷新重试"));
        }
        if let Some(key) = link.key {
            Vault::Github.delete(&key).await?;
        }
        app.db
            .lock()
            .execute("DELETE FROM github_links WHERE owner=?", [&user])?;
    }
    snapshot(&app, &user)
}
async fn star(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    let link = linked(&app, &user)?.ok_or_else(|| Error::invalid("请先连接 GitHub"))?;
    if v["login"] != link.login {
        return Err(Error::conflict("GitHub 账号已变化，请刷新重试"));
    }
    if !link.starred {
        add_star(&app, &user, &link, &access(&link).await?).await?;
    }
    snapshot(&app, &user)
}
async fn add_star(app: &App, user: &str, link: &Link, client: &Client) -> Result<()> {
    identify(app, user, link, client).await?;
    client.star().await?;
    app.db.lock().execute(
        "UPDATE github_links SET starred=1 WHERE owner=? AND github_id=?",
        params![user, link.id],
    )?;
    Ok(())
}

fn wish_id(body: &Value) -> Result<String> {
    let raw = body["id"].as_str().ok_or_else(invalid)?;
    Ok(uuid::Uuid::parse_str(raw)
        .map_err(|_| invalid())?
        .to_string())
}
fn enqueue(app: &App, user: &str, github_id: i64, v: &Value, at: i64) -> Result<String> {
    let id = wish_id(v)?;
    let title = v["title"]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.chars().count() <= 100 && !t.chars().any(char::is_control))
        .ok_or_else(invalid)?;
    let body = v["body"]
        .as_str()
        .map(str::trim)
        .filter(|t| t.chars().count() <= 4000 && !t.contains('\0'))
        .ok_or_else(invalid)?;
    let db = app.db.lock();
    let old: Option<bool> = db.query_row(
        "SELECT owner=? AND github_id=? AND (issue IS NOT NULL OR (title=? AND body=?)) FROM github_wishes WHERE id=?",
        params![user,github_id,title,body,id],|r|r.get(0)).optional()?;
    match old {
        Some(true) => return Ok(id),
        Some(false) => return Err(Error::conflict("内容已变更，请重新许愿")),
        None => (),
    }
    if db.query_row(
        "SELECT count(*) FROM github_wishes WHERE owner=? AND issue IS NULL",
        [user],
        |r| r.get::<_, i64>(0),
    )? >= LIMIT
    {
        return Err(Error::conflict("待发列表已满，请先处理已有许愿"));
    }
    db.execute("INSERT INTO github_wishes(id,owner,github_id,title,body,created_at,retry_at) VALUES(?,?,?,?,?,?,?)",
        params![id,user,github_id,title,body,at,if github_id==0 {0} else {at}])?;
    Ok(id)
}

async fn wish(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    let link = linked(&app, &user)?;
    let account = link.as_ref().map_or(0, |l| l.id);
    if v["login"].as_str() != link.as_ref().map(|l| l.login.as_str()) {
        return Err(Error::conflict("GitHub 连接已变化，请刷新重试"));
    }
    let id = enqueue(&app, &user, account, &v, now())?;
    if let Some(link) = link {
        deliver(&app, &user, &link, Some(&id), false).await?;
    }
    snapshot(&app, &user)
}

async fn retry(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    let link = linked(&app, &user)?
        .filter(|l| v["login"] == l.login)
        .ok_or_else(|| Error::invalid("请先连接 GitHub"))?;
    let id = wish_id(&v)?;
    app.db.lock().execute("UPDATE github_wishes SET github_id=? WHERE id=? AND owner=? AND github_id=0 AND issue IS NULL",
        params![link.id,id,user])?;
    deliver(&app, &user, &link, Some(&id), true).await?;
    snapshot(&app, &user)
}
async fn discard(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    confirmed(&v)?;
    let _guard = app.github.gate.lock().await;
    let user = owner(&app)?;
    let id = wish_id(&v)?;
    let account = linked(&app, &user)?.map_or(0, |l| l.id);
    if app.db.lock().execute(
        "DELETE FROM github_wishes WHERE owner=? AND id=? AND github_id IN (0,?) AND issue IS NULL",
        params![user, id, account],
    )? == 0
    {
        return Err(Error::conflict("许愿状态已变化，请刷新重试"));
    }
    snapshot(&app, &user)
}

// Claim before network access. The retry deadline survives a crash, a restart or a duplicate click.
fn claim(
    app: &App,
    user: &str,
    account: i64,
    one: Option<&str>,
    force: bool,
    at: i64,
) -> Result<Vec<Wish>> {
    let mut db = app.db.lock();
    let tx = db.transaction()?;
    let items = tx.prepare(
        "SELECT id,title,body,attempted,created_at FROM github_wishes WHERE owner=?1 AND github_id=?2 AND github_id>0
         AND issue IS NULL AND (?3 IS NULL OR id=?3) AND (?4 OR retry_at<=?5) ORDER BY created_at,rowid")?
        .query_map(params![user,account,one,force,at],|row| Ok(Wish {
            id:row.get(0)?,title:row.get(1)?,text:row.get(2)?,attempted:row.get(3)?,created:row.get(4)?
        }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    for item in &items {
        tx.execute(
            "UPDATE github_wishes SET retry_at=? WHERE id=?",
            params![at + INTERVAL, item.id],
        )?;
    }
    tx.commit()?;
    Ok(items)
}

async fn send(app: &App, user: &str, link: &Link, client: &Client, items: Vec<Wish>) -> Result<()> {
    let login = identify(app, user, link, client).await?;
    for item in items {
        let marker = format!("<!-- bjut-wish:{} -->", item.id);
        let existing = if item.attempted {
            client
                .existing(link.id, &login, &marker, item.created)
                .await?
        } else {
            None
        };
        let number = match existing {
            Some(n) => n,
            None => {
                same(app, user)?;
                app.db.lock().execute(
                    "UPDATE github_wishes SET attempted=1 WHERE id=?",
                    [&item.id],
                )?;
                client.post(&item.title, &item.text, &marker).await?
            }
        };
        // Retain only a receipt for duplicate requests. Never persist account tokens in SQLite.
        app.db.lock().execute(
            "UPDATE github_wishes SET issue=?,title='',body='',delivered_at=? WHERE id=?",
            params![number, now(), item.id],
        )?;
    }
    Ok(())
}

async fn deliver(app: &App, user: &str, link: &Link, one: Option<&str>, force: bool) -> Result<()> {
    let items = claim(app, user, link.id, one, force, now())?;
    if !items.is_empty() {
        let client = match access(link).await {
            Ok(c) => c,
            Err(_) => return Ok(()),
        };
        // On a lost reply the outbox remains authoritative. A later attempt reconciles the marker.
        let _ = send(app, user, link, &client, items).await;
    }
    Ok(())
}
async fn drain(app: &App) -> Result<()> {
    let _guard = app.github.gate.lock().await;
    let user = owner(app)?;
    if let Some(link) = linked(app, &user)? {
        deliver(app, &user, &link, None, false).await?;
    }
    Ok(())
}
pub fn start(app: App) {
    tokio::spawn(async move {
        loop {
            // This is a local deadline check. No network request is made for an empty/not-yet-due outbox.
            tokio::select! {
                _=app.shutdown.cancelled()=>break,
                _=drain(&app)=>()
            }
            let now = now();
            let next=app.db.lock().query_row("SELECT MIN(retry_at) FROM github_wishes WHERE issue IS NULL AND github_id>0 AND retry_at>?",
                [now],|r|r.get::<_,Option<i64>>(0)).ok().flatten();
            let seconds = next.map_or(300, |at| (at - now).clamp(1, 300));
            tokio::select! {
                _=app.shutdown.cancelled()=>break,
                _=app.github.wake.notified()=>(),
                _=tokio::time::sleep(Duration::from_secs(seconds as u64))=>()
            }
        }
    });
}
