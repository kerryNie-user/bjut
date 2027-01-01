//! Direct network access and authenticated self-service are separate protocols.
//! Only JFSELF may use the configured WebVPN provider.
mod billing;
mod devices;
mod dorm;
mod portal;
pub use portal::{
    CAMPUS, DORM, Environment, NetworkStatus, Observation, PortalLogin, State, Verification,
};

use crate::{BjutClient, Credentials, Error, Result, Value, json, transport::Channel};
pub use billing::{
    Billing, Subscription, Traffic,
    plans::{Plan, PlanChange, PlanOptions},
};
pub use devices::Device;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::Mutex;

pub struct Network<'a>(pub(crate) &'a BjutClient);

struct Scope {
    nonce: String,
    revoked: AtomicBool,
    mutation: Mutex<()>,
}
/// Reuse this handle when refreshing a login for the same account. Revocation
/// invalidates outstanding plan revisions and device keys, even across clones.
#[derive(Clone)]
pub struct AccountScope(Arc<Scope>);

impl Default for AccountScope {
    fn default() -> Self {
        Self(Arc::new(Scope {
            nonce: hex::encode(rand::random::<[u8; 32]>()),
            revoked: AtomicBool::new(false),
            mutation: Mutex::new(()),
        }))
    }
}
impl AccountScope {
    pub fn revoke(&self) {
        self.0.revoked.store(true, Ordering::Release);
    }
    pub fn is_revoked(&self) -> bool {
        self.0.revoked.load(Ordering::Acquire)
    }
    fn check(&self) -> Result<()> {
        if self.is_revoked() {
            return Err(Error::new(
                401,
                "SESSION_EXPIRED",
                "网络服务账号已变更，请重新登录",
            ));
        }
        Ok(())
    }
}

/// A verified JFSELF login. No local storage or background tasks are created.
#[derive(Clone)]
pub struct NetworkSession {
    http: Channel,
    owner: String,
    dashboard: Arc<parking_lot::Mutex<Option<Value>>>,
    binding: String,
    scope: AccountScope,
}
fn unavailable() -> Error {
    Error::new(
        502,
        "CAMPUS_UNAVAILABLE",
        "校园网自助服务暂时不可用，请稍后刷新。",
    )
}
impl Network<'_> {
    pub async fn login(&self, credentials: Credentials<'_>) -> Result<NetworkSession> {
        self.login_in(credentials, &AccountScope::default()).await
    }
    pub async fn login_in(
        &self,
        credentials: Credentials<'_>,
        scope: &AccountScope,
    ) -> Result<NetworkSession> {
        scope.check()?;
        let credentials = credentials.validate()?;
        let (http, dashboard) =
            billing::login(self.0, credentials.username, credentials.password, scope).await?;
        scope.check()?;
        Ok(NetworkSession {
            http,
            dashboard: Arc::new(parking_lot::Mutex::new(Some(dashboard))),
            owner: credentials.username.to_owned(),
            binding: crate::digest(json!([scope.0.nonce, credentials.username]).to_string()),
            scope: scope.clone(),
        })
    }
}
