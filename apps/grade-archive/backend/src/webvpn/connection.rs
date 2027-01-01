use super::login_name;
use crate::{App, Error, Result, Value, error::Input, json, platform::Vault};
use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify};

const HEARTBEAT: Duration = Duration::from_secs(5 * 60);
const RETRY: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Status {
    Idle,
    Direct,
    Connected,
    Expired,
    Offline,
}
impl Status {
    fn interval(self) -> Option<Duration> {
        match self {
            Self::Connected => Some(HEARTBEAT),
            Self::Offline => Some(RETRY),
            Self::Direct | Self::Idle | Self::Expired => None,
        }
    }
}

struct Sample {
    generation: u64,
    owner: String,
    state: Status,
    at: Instant,
}
impl Sample {
    fn current(&self, owner: &str, generation: u64) -> bool {
        self.generation == generation
            && self.owner == owner
            && self
                .state
                .interval()
                .is_none_or(|ttl| self.at.elapsed() < ttl)
    }
}

#[derive(Default)]
pub struct Connection {
    pub(super) login: Mutex<()>,
    sample: Mutex<Option<Sample>>,
    probing: Mutex<()>,
    wake: Notify,
    pub(super) generation: std::sync::Arc<AtomicU64>,
}
impl Connection {
    // Invalidate in-flight session reads without changing the daily sync history.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
    pub fn account_changed(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.wake.notify_one();
    }
}

fn key(owner: &str) -> String {
    bjut_profile::gateway_preference(owner)
}

pub(super) fn direct(app: &App, owner: &str) -> Result<bool> {
    Ok(app.db.setting(&key(owner), "0")? == "1")
}

async fn probe(owner: &str) -> Status {
    // Validate the existing ticket against the school's user-info endpoint only.
    // No sign-in attempt, credential replay, or task is performed by the timer.
    let Ok(ticket) = Vault::WebVpn.read(owner).await else {
        return Status::Offline;
    };
    match super::WebVpn.finish(owner, &ticket).await {
        Ok(_) => Status::Connected,
        Err(e) if matches!(e.code, "WEBVPN_EXPIRED" | "WEBVPN_ACCOUNT") => Status::Expired,
        Err(_) => Status::Offline,
    }
}

pub(super) async fn check(app: &App) -> Result<Status> {
    let cached = || async {
        let owner = app.db.username()?;
        Ok::<_, Error>(
            app.webvpn
                .sample
                .lock()
                .await
                .as_ref()
                .filter(|s| s.current(&owner, app.webvpn.generation()))
                .map(|s| s.state),
        )
    };
    if let Some(state) = cached().await? {
        return Ok(state);
    }
    let _probe = app.webvpn.probing.lock().await;
    if let Some(state) = cached().await? {
        return Ok(state);
    }
    let generation = app.webvpn.generation();
    let owner = app.db.username()?;
    let state = if owner.is_empty() || !Vault::WebVpn.has(&owner).await? {
        Status::Idle
    } else if direct(app, &owner)? {
        Status::Direct
    } else {
        probe(&owner).await
    };
    let mut sample = app.webvpn.sample.lock().await;
    if app.webvpn.generation() != generation || app.db.username()? != owner {
        return Err(Error::missing());
    }
    *sample = Some(Sample {
        generation,
        owner,
        state,
        at: Instant::now(),
    });
    Ok(state)
}

pub(super) async fn set_mode(app: &App, owner: &str, state: Status) -> Result<()> {
    let mut sample = app.webvpn.sample.lock().await;
    app.db
        .set(&key(owner), if state == Status::Direct { "1" } else { "0" })?;
    app.webvpn.account_changed();
    *sample = Some(Sample {
        generation: app.webvpn.generation(),
        owner: owner.into(),
        state,
        at: Instant::now(),
    });
    app.campus.clear();
    app.academics.credentials_changed();
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Switch {
    enabled: bool,
}

pub(super) async fn switch(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let Switch { enabled } =
        serde_json::from_value(v).map_err(|_| Error::invalid("WebVPN 参数无效"))?;
    let _guard = s
        .webvpn
        .login
        .try_lock()
        .map_err(|_| Error::conflict("WebVPN 登录窗口已打开"))?;
    let generation = s.webvpn.generation();
    let id = login_name(s.db.username()?, &json!({}))?;
    if !Vault::WebVpn.has(&id).await? {
        return Err(super::expired());
    }
    let state = if enabled {
        probe(&id).await
    } else {
        Status::Direct
    };
    let _lock = s.account.lock().await;
    if s.webvpn.generation() != generation || s.db.username()? != id {
        return Err(crate::transport::campus::changed().into());
    }
    set_mode(&s, &id, state).await?;
    if state == Status::Connected {
        crate::scheduler::retry_campus(&s)?;
    }
    Ok(Json(json!({"state":state})))
}

pub fn start(app: App) {
    tokio::spawn(async move {
        loop {
            let next = async {
                let state = check(&app).await;
                let delay = match state {
                    Ok(status) => status.interval(),
                    Err(_) => Some(RETRY),
                };
                if let Some(period) = delay {
                    let elapsed = app
                        .webvpn
                        .sample
                        .lock()
                        .await
                        .as_ref()
                        .filter(|_| state.is_ok())
                        .map(|s| s.at.elapsed())
                        .unwrap_or_default();
                    tokio::time::sleep(period.saturating_sub(elapsed)).await;
                } else {
                    std::future::pending::<()>().await;
                }
            };
            tokio::select! {
                _ = app.shutdown.cancelled() => break,
                _ = app.webvpn.wake.notified() => continue,
                _ = next => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn heartbeat_is_shared_and_stops_at_sign_out_or_expiry() {
        let sample = |state, elapsed| Sample {
            generation: 1,
            owner: "alice".into(),
            state,
            at: Instant::now() - elapsed,
        };
        assert!(sample(Status::Connected, RETRY).current("alice", 1));
        assert!(!sample(Status::Connected, HEARTBEAT).current("alice", 1));
        assert!(!sample(Status::Connected, Duration::ZERO).current("bob", 1));
        assert!(!sample(Status::Offline, RETRY).current("alice", 1));
        assert!(!sample(Status::Connected, Duration::ZERO).current("alice", 2));
        for state in [Status::Idle, Status::Expired, Status::Direct] {
            assert_eq!(state.interval(), None);
        }
    }
    #[tokio::test]
    async fn direct_selection_is_account_scoped_and_invalidates_old_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let app = crate::Server::open(":memory:".into(), dir.path().to_path_buf()).unwrap();
        app.db.set("username", "alice").unwrap();
        set_mode(&app, "alice", Status::Direct).await.unwrap();
        assert_eq!(check(&app).await.unwrap(), Status::Direct);
        assert!(direct(&app, "alice").unwrap());
        assert!(!direct(&app, "bob").unwrap());
        let before = app.webvpn.generation();
        set_mode(&app, "alice", Status::Connected).await.unwrap();
        assert_ne!(before, app.webvpn.generation());
        assert!(!direct(&app, "alice").unwrap());
        assert_eq!(check(&app).await.unwrap(), Status::Connected);
        for bad in [
            json!({}),
            json!({"enabled":"true"}),
            json!({"enabled":false,"username":"bob"}),
        ] {
            assert!(switch(State(app.clone()), Input(bad)).await.is_err());
        }
    }
}
