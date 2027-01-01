// The campus portal and the network self-service portal use different credentials.
// A service lookup never consults the academic password, even for identical usernames.
use crate::{App, Error, Result, Value, db, error::Input, json, network, platform::Vault};
use axum::{
    Router,
    extract::{Path, State},
    http::StatusCode,
    routing::put,
};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Hash, Eq, PartialEq)]
pub enum Service {
    My,
    Network,
}

impl Service {
    fn parse(name: &str) -> Result<Self> {
        match name {
            "my" => Ok(Self::My),
            "network" => Ok(Self::Network),
            _ => Err(Error::invalid("未知账号类型")),
        }
    }
    pub fn vault(self) -> Vault {
        match self {
            Self::My => Vault::My,
            Self::Network => Vault::Network,
        }
    }
    fn key(self) -> &'static str {
        match self {
            Self::My => bjut_profile::MY_USER,
            Self::Network => bjut_profile::NETWORK_USER,
        }
    }
    fn revision(self) -> &'static str {
        match self {
            Self::My => "my_revision",
            Self::Network => "network_revision",
        }
    }
    pub fn missing(self) -> Error {
        Error::new(
            400,
            "MISSING_CREDENTIALS",
            match self {
                Self::My => "请在设置中保存 MY 账号和密码",
                Self::Network => "请在设置中保存校园网账号和密码",
            },
        )
    }
    pub fn username(self, app: &App) -> Result<String> {
        app.db.setting(self.key(), "")
    }
    pub fn scope(self, app: &App) -> Result<Option<String>> {
        let db = app.db.lock();
        let Some(name) = db::get(&db, self.key())?.filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        Ok(Some(crate::digest(serde_json::to_vec(&(
            self.key(),
            name,
            db::get(&db, self.revision())?,
        ))?)))
    }
    // A slow portal retry may only delay edits to the network credential.
    async fn lock_network(self, app: &App) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        if self == Self::Network {
            Some(app.network_login.lock().await)
        } else {
            None
        }
    }
    async fn status(self, app: &App) -> Result<Value> {
        let name = self.username(app)?;
        if name.is_empty()
            && app.db.get(self.key())?.is_none()
            && app.db.get("legacy_login_source")?.is_some()
        {
            return Ok(json!({"username":"","hasPassword":false,"migrationPending":true}));
        }
        let scope = self.scope(app)?;
        let saved = if name.is_empty() {
            false
        } else if let Ok(saved) = self.vault().has(&name).await {
            saved
        } else {
            return Ok(json!({"username":name,"hasPassword":false,"unavailable":true}));
        };
        if name != self.username(app)? || scope != self.scope(app)? {
            return Err(Error::conflict("账号已更新，请刷新设置"));
        }
        Ok(json!({"username": name, "hasPassword": saved}))
    }
    fn select(self, app: &App, name: &str) -> Result<()> {
        let mut db = app.db.lock();
        let tx = db.transaction()?;
        db::set(&tx, self.key(), name)?;
        db::set(&tx, self.revision(), &uuid::Uuid::new_v4().to_string())?;
        tx.commit()?;
        drop(db);
        app.campus.invalidate(self);
        if self == Service::Network {
            network::credentials_changed(app);
        }
        app.reschedule.notify_one();
        Ok(())
    }
}

// A missing service key belongs to an older database. Even an empty value is
// final: a fresh install or a deliberately removed account must stay empty.
pub async fn migrate(app: &App) -> Result<()> {
    const SOURCE: &str = "legacy_login_source";
    let mut missing = Vec::new();
    for service in [Service::My, Service::Network] {
        if app.db.get(service.key())?.is_none() {
            missing.push(service);
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    let name = app.db.username()?;
    let fingerprint = crate::digest(serde_json::to_vec(&(&name, app.db.get("login_revision")?))?);
    let previous = app.db.get(SOURCE)?;
    if name.is_empty() || previous.as_ref().is_some_and(|old| old != &fingerprint) {
        for service in missing {
            app.db.set(service.key(), "")?;
        }
        return Ok(());
    }
    // A retry after a locked keyring must not pick up a later academic login.
    if previous.is_none() {
        app.db.set(SOURCE, &fingerprint)?;
    }
    if !Vault::Academic.has(&name).await? {
        return Ok(());
    }
    let password = Vault::Academic.read(&name).await?;
    let mut outcome = Ok(());
    for service in missing {
        let vault = service.vault();
        let copy = async {
            // The independent network tool may already have stored this account.
            if !vault.has(&name).await? {
                vault.save(&name, &password).await?;
                if vault.read(&name).await?.as_str() != password.as_str() {
                    return Err(service.missing());
                }
            }
            service.select(app, &name)
        }
        .await;
        if copy.is_err() {
            outcome = copy;
        }
    }
    outcome
}

pub fn routes() -> Router<App> {
    Router::new().route(
        "/api/settings/credentials/{service}",
        put(save).delete(remove),
    )
}

pub async fn statuses(app: &App) -> Result<Value> {
    let (my, network) = tokio::try_join!(Service::My.status(app), Service::Network.status(app))?;
    Ok(json!({"my":my,"network":network}))
}

async fn save(
    State(app): State<App>,
    Path(key): Path<String>,
    Input(body): Input,
) -> Result<StatusCode> {
    let service = Service::parse(&key)?;
    let _network = service.lock_network(&app).await;
    let _guard = app.account.lock().await;
    let previous = service.username(&app)?;
    let (name, secret) = if let Some(expected) = body["copyAcademic"].as_str() {
        if expected.is_empty() || body.as_object().is_none_or(|o| o.len() != 1) {
            return Err(Error::invalid("请选择已保存的教务账号"));
        }
        if !previous.is_empty() || app.db.username()? != expected {
            return Err(Error::conflict("账号已变更，请刷新设置"));
        }
        // Copy only on explicit request. Neither the response nor the browser sees the secret.
        (expected, Vault::Academic.read(expected).await?)
    } else {
        let user = body["username"].as_str().unwrap_or_default().trim();
        let password = body["password"].as_str().unwrap_or_default();
        if body.as_object().is_none_or(|o| o.len() != 2)
            || user.is_empty()
            || user.len() > 256
            || user.chars().any(char::is_control)
            || password.is_empty()
            || password.contains('\0')
        {
            return Err(Error::invalid("请填写有效的账号和密码"));
        }
        (user, Zeroizing::new(password.to_owned()))
    };
    let vault = service.vault();
    let cleanup = !previous.is_empty() && previous != name && vault.has(&previous).await?;
    let new_entry = previous != name && !vault.has(name).await?;
    vault.save(name, &secret).await?;
    if let Err(error) = service.select(&app, name) {
        if new_entry {
            let _ = vault.delete(name).await;
        }
        return Err(error);
    }
    if cleanup && vault.delete(&previous).await.is_err() {
        return Err(Error::new(
            500,
            "PREVIOUS_CREDENTIAL_RETAINED",
            "新账号已保存，旧密码仍保留在本机",
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    State(app): State<App>,
    Path(key): Path<String>,
    Input(body): Input,
) -> Result<StatusCode> {
    let service = Service::parse(&key)?;
    let _network = service.lock_network(&app).await;
    let _guard = app.account.lock().await;
    let name = service.username(&app)?;
    if name.is_empty() || body != json!({"username": name}) {
        return Err(Error::conflict("账号已变更，请刷新设置"));
    }
    let vault = service.vault();
    if vault.has(&name).await? {
        vault.delete(&name).await?;
    }
    service.select(&app, "")?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, fixture};

    #[tokio::test]
    async fn a_fresh_install_never_falls_back_to_a_later_academic_login() {
        let (_dir, app) = fixture();
        migrate(&app).await.unwrap();
        app.db.set("username", "academic-only").unwrap();
        migrate(&app).await.unwrap();
        for (path, service) in [
            ("/api/mail", "MY"),
            ("/api/network/billing", "校园网"),
            ("/api/network/devices", "校园网"),
            ("/api/network/plans", "校园网"),
        ] {
            let (code, value) = call(&app, path, "POST", json!({})).await;
            assert_eq!(code, 400, "{path} {value}");
            assert_eq!(value["code"], "MISSING_CREDENTIALS");
            assert!(value["message"].as_str().unwrap().contains(service));
        }
        assert!(Service::Network.username(&app).unwrap().is_empty());
        assert!(Service::My.username(&app).unwrap().is_empty());
        for (service, data) in [
            ("unknown", json!({"username":"x","password":"invalid"})),
            ("my", json!({"username":"x","password":""})),
            (
                "network",
                json!({"username":"x","password":"invalid","service":"my"}),
            ),
            ("my", json!({"username":"x","copyAcademic":"academic-only"})),
            ("network", json!({"copyAcademic":"another-account"})),
        ] {
            let (status, _) = call(
                &app,
                &format!("/api/settings/credentials/{service}"),
                "PUT",
                data,
            )
            .await;
            assert!(matches!(status, 400 | 409));
        }
        assert_eq!(app.db.username().unwrap(), "academic-only");
    }

    #[tokio::test]
    async fn a_pending_migration_cannot_copy_a_different_academic_login() {
        let (_dir, app) = fixture();
        app.db.set("username", "new").unwrap();
        app.db.set("legacy_login_source", "previous").unwrap();
        app.db.set("network_username", "existing").unwrap();
        migrate(&app).await.unwrap();
        assert_eq!(app.db.get("my_username").unwrap().as_deref(), Some(""));
        assert_eq!(Service::Network.username(&app).unwrap(), "existing");
    }

    #[tokio::test]
    #[ignore = "writes and removes uniquely named synthetic entries in three OS vaults"]
    async fn disposable_vault_roundtrip_same_name_different_services() {
        let (_dir, app) = fixture();
        let name = format!("bjut-test-{}", uuid::Uuid::new_v4());
        let vaults = [Vault::Academic, Vault::My, Vault::Network];
        for vault in vaults {
            assert!(!vault.has(&name).await.unwrap());
        }
        let user = name.clone();
        let task = tokio::spawn(async move {
            let route = "/api/settings/credentials";
            let my = "/api/settings/credentials/my";
            let net = "/api/settings/credentials/network";
            let save = |p: &str| json!({"username":user, "password":p});
            let read = |vault: Vault| vault.read(&user);
            assert_eq!(call(&app, route, "PUT", save("academic-test")).await.0, 204);
            migrate(&app).await.unwrap();
            for key in vaults {
                assert_eq!(read(key).await.unwrap().as_str(), "academic-test");
            }
            assert_eq!(
                call(&app, my, "DELETE", json!({"username":user})).await.0,
                204
            );
            migrate(&app).await.unwrap();
            assert!(!Vault::My.has(&user).await.unwrap());
            assert_eq!(
                call(&app, my, "PUT", json!({"copyAcademic":user})).await.0,
                204
            );
            assert_eq!(read(Vault::My).await.unwrap().as_str(), "academic-test");
            assert_eq!(call(&app, net, "PUT", save("network-test")).await.0, 204);
            assert_eq!(call(&app, my, "PUT", save("my-test")).await.0, 204);
            assert_eq!(
                call(&app, net, "PUT", json!({"copyAcademic":user})).await.0,
                409
            );
            assert_eq!(call(&app, route, "PUT", save("changed-test")).await.0, 204);
            migrate(&app).await.unwrap();
            for (vault, password) in [
                (Vault::Academic, "changed-test"),
                (Vault::My, "my-test"),
                (Vault::Network, "network-test"),
            ] {
                assert_eq!(read(vault).await.unwrap().as_str(), password);
            }
            let settings = call(&app, "/api/settings", "GET", Value::Null).await.1;
            for key in ["my", "network"] {
                assert_eq!(
                    settings["accounts"][key],
                    json!({"username":user,"hasPassword":true})
                );
            }
            let rows = db::rows(&app.db.lock(), "SELECT value FROM settings", []).unwrap();
            for secret in ["academic-test", "changed-test", "my-test", "network-test"] {
                assert!(
                    !settings.to_string().contains(secret)
                        && !json!(rows).to_string().contains(secret)
                );
            }
            assert_eq!(
                call(&app, net, "DELETE", json!({"username":"stale"}))
                    .await
                    .0,
                409
            );
            assert_eq!(
                call(&app, my, "DELETE", json!({"username":user})).await.0,
                204
            );
            assert!(!Vault::My.has(&user).await.unwrap());
            assert_eq!(read(Vault::Network).await.unwrap().as_str(), "network-test");
            assert_eq!(call(&app, route, "DELETE", json!({})).await.0, 204);
            assert_eq!(read(Vault::Network).await.unwrap().as_str(), "network-test");
        })
        .await;
        for vault in vaults {
            if vault.has(&name).await.unwrap() {
                vault.delete(&name).await.unwrap();
            }
            assert!(!vault.has(&name).await.unwrap());
        }
        task.unwrap();
    }
}
