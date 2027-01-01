use super::{require_same_account, session, single};
use crate::{App, Error, Result, Value, error::Input, json};
use axum::{Json, extract::State};
use bjut_sdk::jwglxt::classrooms::{Classrooms, ScheduleQuery, Search};
use std::{sync::Arc, time::Instant};
#[derive(Default)]
pub(super) struct Catalog {
    current: parking_lot::Mutex<Option<Arc<Context>>>,
    opening: tokio::sync::Mutex<()>,
}
struct Context {
    owner: String,
    scope: String,
    loaded: Instant,
    catalog: Classrooms,
}
impl Catalog {
    pub fn clear(&self) {
        self.current.lock().take();
    }
    async fn open(&self, app: &App, force: bool) -> Result<Arc<Context>> {
        let _lock = self.opening.lock().await;
        let scope = super::connection_scope(app)?;
        if !force
            && let Some(ctx) = self.current.lock().clone()
            && ctx.loaded.elapsed().as_secs() < 300
            && ctx.scope == scope
        {
            return Ok(ctx);
        }
        let (session, owner) = session(app).await?;
        let catalog = session.classrooms().await?;
        if super::connection_scope(app)? != scope {
            return Err(Error::missing());
        }
        let ctx = Arc::new(Context {
            owner,
            scope,
            catalog,
            loaded: Instant::now(),
        });
        *self.current.lock() = Some(ctx.clone());
        Ok(ctx)
    }
}

fn invalid() -> Error {
    Error::invalid("请选择有效的校区、日期和节次")
}
pub(super) async fn refresh(app: &App) -> Result<()> {
    let ctx = app.academics.rooms.open(app, true).await?;
    if ctx
        .catalog
        .options()
        .campuses
        .iter()
        .any(|campus| campus.periods.is_empty())
    {
        return Err(Error::parse());
    }
    Ok(())
}
pub(super) async fn options(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(invalid());
    }
    let ctx = app.academics.rooms.open(&app, false).await?;
    Ok(Json(json!(ctx.catalog.options())))
}
#[derive(serde::Serialize)]
enum Query {
    Free(Search),
    Schedule(ScheduleQuery),
}
impl Query {
    async fn run(&self, ctx: &Context) -> Result<Value> {
        match self {
            Self::Free(q) => Ok(json!(ctx.catalog.search(q).await?)),
            Self::Schedule(q) => Ok(json!(ctx.catalog.schedule(q).await?)),
        }
    }
}
pub(super) async fn schedule(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let q = serde_json::from_value(body).map_err(|_| invalid())?;
    execute(app, Query::Schedule(q)).await.map(Json)
}
pub(super) async fn search(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let q: Search = serde_json::from_value(body).map_err(|_| invalid())?;
    execute(app, Query::Free(q)).await.map(Json)
}
async fn execute(app: App, q: Query) -> Result<Value> {
    let key = format!("classrooms:{}", crate::digest(serde_json::to_vec(&q)?));
    single(app, key, move |s| async move {
        let catalog = &s.academics.rooms;
        let ctx = catalog.open(&s, false).await?;
        let result = match q.run(&ctx).await {
            Err(e) if e.code == "AUTHENTICATION_FAILED" && ctx.loaded.elapsed().as_secs() >= 60 => {
                require_same_account(&s.db.lock(), &ctx.owner)?;
                q.run(&*catalog.open(&s, true).await?).await?
            }
            other => other?,
        };
        require_same_account(&s.db.lock(), &ctx.owner)?;
        if ctx.scope != super::connection_scope(&s)? {
            return Err(crate::transport::campus::changed().into());
        }
        Ok(result)
    })
    .await
}
