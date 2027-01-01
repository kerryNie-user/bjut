use super::{require_same_account, session};
use crate::{App, Error, Result, Value, error::Input, json, now};
use axum::{Json, extract::State};
use bjut_sdk::jwglxt::plan::Plan;
use serde::Deserialize;
use std::{sync::Arc, time::Instant};

pub(super) struct Snapshot {
    scope: String,
    fetched: Instant,
    plan: Plan,
    checked_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    group: Option<String>,
    #[serde(default)]
    refresh: bool,
}

pub(super) async fn view(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let req: Request =
        serde_json::from_value(body).map_err(|_| Error::invalid("培养方案参数无效"))?;
    load(app, req).await.map(Json)
}
pub(super) async fn refresh(app: App) -> Result<()> {
    load(
        app,
        Request {
            group: None,
            refresh: true,
        },
    )
    .await
    .map(|_| ())
}
async fn load(app: App, req: Request) -> Result<Value> {
    let mut entry = app.academics.plan.lock().await;
    let user = app.db.username()?;
    let scope = super::connection_scope(&app)?;
    if req.refresh
        || entry
            .as_ref()
            .is_none_or(|s| s.scope != scope || s.fetched.elapsed().as_secs() > 300)
    {
        let (session, owner) = session(&app).await?;
        let hint = app
            .db
            .get("timetable_current_term")?
            .filter(|t| super::valid_term(t));
        let plan = session.plan(hint.as_deref()).await?;
        require_same_account(&app.db.lock(), &owner)?;
        let fetched = Instant::now();
        if super::connection_scope(&app)? != scope {
            return Err(crate::transport::campus::changed().into());
        }
        *entry = Some(Arc::new(Snapshot {
            scope: scope.clone(),
            plan,
            fetched,
            checked_at: now(),
        }));
        let weak = std::sync::Arc::downgrade(&app);
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(300)).await;
            if let Some(app) = weak.upgrade() {
                let mut slot = app.academics.plan.lock().await;
                if slot.as_ref().is_some_and(|s| s.fetched == fetched) {
                    slot.take();
                }
            }
        });
    }
    let snapshot = entry.clone().ok_or_else(Error::missing)?;
    // Only refreshing the common catalog needs the lock. Each course group
    // can be read independently, even if another group is slow.
    drop(entry);
    let result = if let Some(id) = req.group {
        let response = snapshot.plan.courses(&id).await;
        if response.as_ref().is_err_and(|e| e.status != 400) {
            let mut current = app.academics.plan.lock().await;
            if current.as_ref().is_some_and(|s| Arc::ptr_eq(s, &snapshot)) {
                current.take();
            }
        }
        json!({"group":id,"courses":response?,"checkedAt":now()})
    } else {
        json!({"groups":snapshot.plan.groups(),"profile":snapshot.plan.profile,"checkedAt":snapshot.checked_at})
    };
    require_same_account(&app.db.lock(), &user)?;
    if scope != super::connection_scope(&app)? {
        return Err(crate::transport::campus::changed().into());
    }
    Ok(result)
}
