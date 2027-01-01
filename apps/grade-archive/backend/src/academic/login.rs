//! A short shared login for concurrent academic reads. Only the chosen
//! account shares the in-flight result; a new account never waits for it.
use super::{Session, session_scope};
use crate::{App, Error, Result, platform};
use parking_lot::Mutex;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::OnceCell;

#[derive(Default)]
pub(super) struct Logins(Mutex<Option<Arc<Opening>>>);
struct Opening {
    scope: String,
    network: u64,
    scheduled: bool,
    result: OnceCell<Result<(Instant, Session)>>,
}

impl Opening {
    fn check(&self, s: &App) -> Result<()> {
        if session_scope(s)? != self.scope {
            return Err(Error::missing());
        }
        if self.network != s.network.revision() {
            return Err(crate::transport::campus::changed().into());
        }
        Ok(())
    }
}

impl Logins {
    pub(super) fn clear(&self) {
        self.0.lock().take();
    }

    fn reserve(&self, scope: String, network: u64, scheduled: bool) -> Arc<Opening> {
        let mut slot = self.0.lock();
        if let Some(old) = slot.as_ref()
            && old.scope == scope
            && old.network == network
            && match old.result.get() {
                None => true,
                Some(Ok((at, _))) => {
                    (scheduled && old.scheduled) || at.elapsed() < Duration::from_secs(10)
                }
                Some(Err(_)) => false,
            }
        {
            return old.clone();
        }
        let opening = Arc::new(Opening {
            scope,
            network,
            scheduled,
            result: OnceCell::new(),
        });
        *slot = Some(opening.clone());
        opening
    }
}

pub(super) async fn open(s: &App, base: &str, user: &str, password: &str) -> Result<Session> {
    let sdk = crate::webvpn::sdk(s, user, base)?;
    Ok(sdk
        .jwglxt()
        .login(bjut_sdk::Credentials::new(user, password))
        .await?)
}

pub(super) async fn session(s: &App) -> Result<(Session, String)> {
    let scope = session_scope(s)?;
    let user = s.db.username()?;
    if user.is_empty() {
        return Err(Error::missing());
    }
    let opening = s
        .academics
        .logins
        .reserve(scope, s.network.revision(), s.schedule.running());
    let (_, login) = opening
        .result
        .get_or_init(|| async {
            let password = platform::read(&user).await?;
            let base = s.db.base()?;
            opening.check(s)?;
            let session = open(s, &base, &user, &password).await?;
            Ok((Instant::now(), session))
        })
        .await
        .clone()?;
    opening.check(s)?;
    Ok((login, user))
}

#[test]
fn share_only_the_current_sign_in() {
    let logins = Logins::default();
    let a = logins.reserve("one".into(), 1, false);
    assert!(Arc::ptr_eq(&a, &logins.reserve("one".into(), 1, false)));
    assert!(!Arc::ptr_eq(&a, &logins.reserve("two".into(), 1, true)));
    let b = logins.reserve("two".into(), 1, false);
    assert!(!Arc::ptr_eq(&b, &logins.reserve("two".into(), 2, false)));
    let c = logins.reserve("two".into(), 2, false);
    assert!(c.result.set(Err(Error::remote())).is_ok());
    assert!(!Arc::ptr_eq(&c, &logins.reserve("two".into(), 2, false)));
}
