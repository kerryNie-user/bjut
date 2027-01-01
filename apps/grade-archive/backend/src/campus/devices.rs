use super::{Account, Item, invalid, report};
use crate::{App, Error, Result, Value, accounts::Service, error::Input, json, now};
use axum::{Json, extract::State};
use bjut_sdk::{Credentials, network::NetworkSession};
use std::{sync::Arc, time::Instant};
impl Account {
    // Only a dashboard verified against the saved account may supply a session.
    pub(super) async fn login_self_service(
        self: &Arc<Self>,
        app: &App,
        refresh: bool,
    ) -> Result<NetworkSession> {
        if self.service != Service::Network {
            return Err(Error::internal());
        }
        self.check(app)?;
        let mut slot = self.self_service.lock().await;
        if let Some((stamp, client)) = &*slot
            && stamp.elapsed().as_secs() < 60
            && (!refresh || client.is_err() && stamp.elapsed().as_secs() < 15)
        {
            return client.clone();
        }
        let pw = Service::Network
            .vault()
            .read(&self.name)
            .await
            .map_err(|_| Service::Network.missing())?;
        self.check(app)?;
        let owner = app.db.username()?;
        let sdk = crate::webvpn::sdk(app, &owner, crate::transport::campus::SCHOOL)?;
        let result = sdk
            .network()
            .login_in(Credentials::new(&self.name, &pw), &self.scope)
            .await
            .map_err(Error::from);
        if app.db.username()? != owner {
            return Err(Error::missing());
        }
        self.check(app)?;
        let stamp = Instant::now();
        // Billing and device reads share one sign-in, including a temporary outage.
        *slot = Some((stamp, result.clone()));
        self.expire(Item::SelfService, stamp);
        result
    }
}

pub(super) async fn view(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    load(&app, super::refresh(&body)?).await.map(Json)
}

pub(super) async fn load(app: &App, force: bool) -> Result<Value> {
    let account = app.campus.account(app, Service::Network)?;
    let _guard = account.servicing.lock().await;
    let mut devices = account.devices.lock().await;
    account.check(app)?;
    if !force
        && let Some((at, value)) = &*devices
        && at.elapsed().as_secs() < 60
    {
        return Ok(value.clone());
    }
    let client = account
        .login_self_service(app, false)
        .await
        .map_err(report)?;
    account.check(app)?;
    let result = client.devices().await.map_err(Error::from);
    if result.is_err() {
        account.self_service.lock().await.take();
    }
    account.check(app)?;
    let value = json!({"devices":result.map_err(report)?,"checkedAt":now()});
    let at = Instant::now();
    *devices = Some((at, value.clone()));
    account.expire(Item::Devices, at);
    Ok(value)
}

pub(super) async fn disconnect(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let key = super::item(&v, "key", 64)?;
    if !re!(r"^[a-f0-9]{64}$").is_match(key) || v != json!({"key":key,"confirm":true}) {
        return Err(invalid());
    }
    let _network = app
        .network_login
        .try_lock()
        .map_err(|_| Error::conflict("校园网正在处理其他操作，请稍后重试"))?;
    let a = app.campus.account(&app, Service::Network)?;
    let _guard = a
        .servicing
        .try_lock()
        .map_err(|_| Error::conflict("正在操作网络服务，请稍后再试"))?;
    let c = a.login_self_service(&app, false).await.map_err(report)?;
    a.devices.lock().await.take();
    a.check(&app)?;
    c.disconnect(key).await?;
    a.check(&app)?;
    Ok(Json(json!({"disconnected":true})))
}
