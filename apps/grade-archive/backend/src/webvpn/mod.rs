mod connection;
mod routing;
use crate::transport::campus;
pub mod window;
use crate::{
    App, Error, Result, Value,
    error::Input,
    json,
    platform::{self, Vault},
};
use axum::{Json, Router, extract::State, routing::post};
use bjut_sdk::{
    AccessPolicy,
    webvpn::{COOKIE, GATEWAY, WebVpn},
};
pub use connection::{Connection, start};
use std::{process::Stdio, time::Duration};
use tokio::io::AsyncWriteExt;
use url::Url;
use zeroize::Zeroizing;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/webvpn/status", post(status))
        .route("/api/webvpn/links", post(links))
        .route("/api/webvpn/switch", post(connection::switch))
        .route("/api/webvpn/connect", post(connect))
        .route("/api/webvpn/disconnect", post(disconnect))
}
async fn links(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    Ok(Json(routing::links(&s).await?))
}

fn expired() -> Error {
    Error::new(401, "WEBVPN_EXPIRED", "WebVPN 已过期，请在网络页重新登录")
}
fn login_name(current: String, v: &Value) -> Result<String> {
    if *v == json!({}) && !current.is_empty() {
        return Ok(current);
    }
    if let Some(id) = v["username"].as_str()
        && *v == json!({"username":id})
        && re!(r"^[a-zA-Z0-9@._-]{1,80}$").is_match(id)
        && (current.is_empty() || current == id)
    {
        return Ok(id.to_owned());
    }
    Err(Error::invalid("请先填写本机教务账号"))
}

async fn status(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    let state = connection::check(&s).await?;
    Ok(Json(json!({"state":state})))
}
async fn connect(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let previous = s.db.username()?;
    let id = login_name(previous.clone(), &v)?;
    let _guard = s
        .webvpn
        .login
        .try_lock()
        .map_err(|_| Error::conflict("WebVPN 登录窗口已打开"))?;
    let mut process = platform::command(
        std::env::current_exe()?
            .to_str()
            .ok_or_else(Error::internal)?,
    )
    .arg("--webvpn-login")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .spawn()?;
    process
        .stdin
        .take()
        .ok_or_else(Error::internal)?
        .write_all(b"BJUTVPN1")
        .await?;
    let out = tokio::time::timeout(Duration::from_secs(310), process.wait_with_output())
        .await
        .map_err(|_| expired())??;
    let bytes = Zeroizing::new(out.stdout);
    if !out.status.success() || bytes.is_empty() {
        return Err(Error::invalid("未完成 WebVPN 登录"));
    }
    let secret = std::str::from_utf8(&bytes).map_err(|_| expired())?;
    WebVpn.finish(&id, secret).await?;
    let _lock = s.account.lock().await;
    if s.db.username()? != previous {
        return Err(Error::missing());
    }
    Vault::WebVpn.save(&id, secret).await?;
    connection::set_mode(&s, &id, connection::Status::Connected).await?;
    if !previous.is_empty() {
        crate::scheduler::retry_campus(&s)?;
    }
    Ok(Json(json!({"state":"connected"})))
}
async fn disconnect(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let _guard = s
        .webvpn
        .login
        .try_lock()
        .map_err(|_| Error::conflict("请先关闭 WebVPN 登录窗口"))?;
    let _lock = s.account.lock().await;
    if v != json!({}) {
        return Err(Error::invalid("WebVPN 参数无效"));
    }
    let id = login_name(s.db.username()?, &v)?;
    if Vault::WebVpn.has(&id).await? {
        Vault::WebVpn.delete(&id).await?;
    }
    connection::set_mode(&s, &id, connection::Status::Idle).await?;
    Ok(Json(json!({"state":"idle"})))
}

pub(crate) fn sdk(app: &App, owner: &str, base: &str) -> Result<bjut_sdk::BjutClient> {
    use bjut_sdk::{BjutClient, Config, transport::Connectivity};
    let config = Config {
        academic_site: Url::parse(base)?,
        access: AccessPolicy::Auto,
        ..Config::default()
    };
    let epochs = Connectivity::new(app.network.revision.clone(), app.webvpn.generation.clone());
    let sdk = BjutClient::new(config)?.with_routes(app.campus_routes.clone(), epochs);
    if owner.is_empty() || connection::direct(app, owner)? {
        return Ok(sdk);
    }
    let owner = owner.to_owned();
    Ok(sdk.with_gateway_provider(move || {
        let owner = owner.clone();
        async move {
            let convert = |e: bjut_profile::Error| {
                let e = Error::from(e);
                bjut_sdk::Error::new(e.status.as_u16(), e.code, e.message)
            };
            if !Vault::WebVpn.has(&owner).await.map_err(convert)? {
                return Err(campus::requires_gateway());
            }
            let ticket = Vault::WebVpn.read(&owner).await.map_err(convert)?;
            WebVpn.finish(&owner, &ticket).await
        }
    }))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_run_cannot_replace_an_existing_owner() {
        assert_eq!(
            login_name(String::new(), &json!({"username":"abc"})).unwrap(),
            "abc"
        );
        assert_eq!(login_name("abc".into(), &json!({})).unwrap(), "abc");
        for v in [
            json!({"username":"xyz"}),
            json!({"username":"abc","x":1}),
            json!({"username":"a\nb"}),
        ] {
            assert!(login_name("abc".into(), &v).is_err());
        }
        assert!(login_name(String::new(), &json!({})).is_err());
    }
}
