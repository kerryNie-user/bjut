use super::Network;
use crate::{App, Error, Result, Value, db::Db, error::Input, json};
use axum::{Json, extract::State};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const KEY: &str = "network.autoPause";
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    All,
    Campus,
    Dorm,
}
#[derive(Clone, Copy, Deserialize, Serialize)]
pub(super) struct Pause {
    scope: Scope,
    until: Option<i64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    scope: Scope,
    // zero resumes, null waits for a manual resume
    minutes: Option<u32>,
}
impl Pause {
    fn active(self) -> bool {
        self.until
            .is_none_or(|at| at > Utc::now().timestamp_millis())
    }
    pub(super) fn delay(self) -> Option<Duration> {
        let ms = self.until?.saturating_sub(Utc::now().timestamp_millis());
        Some(Duration::from_millis(ms.max(0) as u64))
    }
    fn matches(self, env: &str) -> bool {
        self.active()
            && matches!(
                (self.scope, env),
                (Scope::All, _) | (Scope::Campus, "campus") | (Scope::Dorm, "dorm")
            )
    }
}
impl Network {
    pub(crate) fn paused(&self, env: &str) -> bool {
        self.sleeping() || self.pause.lock().is_some_and(|p| p.matches(env))
    }
    pub(super) fn pause_value(&self) -> Value {
        json!(self.pause.lock().filter(|p| p.active()))
    }
    pub(super) fn restore_pause(&self, db: &Db) {
        let value = db
            .get(KEY)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<Pause>(&s).ok());
        *self.pause.lock() = value.filter(|p| p.active());
    }
    pub(super) fn expire_pause(&self, db: &Db) {
        let mut p = self.pause.lock();
        if p.is_some_and(|v| !v.active()) {
            p.take();
            let _ = db.set(KEY, "null");
        }
    }
}

pub(super) async fn update(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请选择自动联网暂停范围和时长");
    if body.get("minutes").is_none() {
        return Err(invalid());
    }
    let input: Update = serde_json::from_value(body).map_err(|_| invalid())?;
    let value = match input.minutes {
        Some(0) => None,
        Some(1..=1440) | None => Some(Pause {
            scope: input.scope,
            until: input
                .minutes
                .map(|n| Utc::now().timestamp_millis() + i64::from(n) * 60000),
        }),
        _ => return Err(invalid()),
    };
    let n = &app.network;
    {
        let mut pause = n.pause.lock();
        app.db.set(KEY, &serde_json::to_string(&value)?)?;
        *pause = value;
    }
    n.notify_state();
    n.change();
    Ok(Json(n.snapshot()))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;
    #[tokio::test]
    async fn pause_survives_restart_and_does_not_spend_an_attempt() {
        let (_dir, app) = crate::tests::fixture();
        let _ = update(
            State(app.clone()),
            Input(json!({"scope":"campus","minutes":30})),
        )
        .await
        .unwrap();
        let n = Network::default();
        n.restore_pause(&app.db);
        assert!(n.paused("campus"));
        assert!(!n.paused("dorm"));
        n.set_sleeping(true);
        assert!(n.paused("dorm"));
        assert_eq!(n.pause_value()["scope"], "campus");
        n.set_sleeping(false);
        assert!(n.paused("campus"));
        assert!(!n.paused("dorm"));
        n.monitoring.store(true, Ordering::Release);
        let captive =
            json!({"environment":"campus","ssid":"bjut_wifi","state":"captive","configured":true});
        assert!(!n.record(&captive));
        assert!(n.attempt.lock().is_none());
        n.pause.lock().as_mut().unwrap().until = Some(1);
        n.expire_pause(&app.db);
        assert!(n.record(&captive));
        assert!(n.pause_value().is_null());
        let _ = update(
            State(app.clone()),
            Input(json!({"scope":"all","minutes":null})),
        )
        .await
        .unwrap();
        assert!(app.network.paused("dorm"));
        let _ = update(
            State(app.clone()),
            Input(json!({"scope":"all","minutes":0})),
        )
        .await
        .unwrap();
        assert!(!app.network.paused("campus"));
    }
}
