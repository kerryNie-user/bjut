use crate::{App, Error, Result, Value, error::Input, json};
use axum::{
    Json,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use chaoxing_sdk::{TaskKind as Kind, TaskList};
use chrono::{FixedOffset, Utc};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
const LINK_LIFETIME: Duration = Duration::from_secs(3600);
pub(super) type Lists = HashMap<Kind, Listing>;

pub(super) struct Listing {
    at: Instant,
    rows: Value,
    tasks: TaskList,
}

pub(super) async fn list(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    if !super::strict(&body, &["kind", "cached"])
        || body.get("cached").is_some_and(|v| !v.is_boolean())
    {
        return Err(Error::invalid("学习通列表参数无效"));
    }
    let kind = Kind::parse(body["kind"].as_str().unwrap_or_default())?;
    Ok(Json(load(&app, kind, body["cached"] == true).await?))
}

pub(super) async fn load(app: &App, kind: Kind, cached: bool) -> Result<Value> {
    let (session, courses, owner) = {
        let inner = app.learning.inner.lock();
        if cached
            && let Some(list) = inner.task_lists.get(&kind)
            && list.at.elapsed() < LINK_LIFETIME
        {
            return Ok(list.rows.clone());
        }
        (
            inner
                .session
                .clone()
                .ok_or_else(|| Error::invalid("请先登录学习通"))?,
            inner.courses.clone(),
            inner.account.clone(),
        )
    };
    let tasks = session.tasks(kind, &courses).await?;
    let mut value = json!(&tasks);
    let now = Utc::now();
    if kind == Kind::Work {
        let today = now
            .with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap())
            .date_naive();
        value["currentCourseIds"] = json!(super::terms::current_courses(
            &courses,
            &app.db,
            &today.to_string()
        )?);
    }
    let mut inner = app.learning.inner.lock();
    if owner != inner.account
        || !inner
            .session
            .as_ref()
            .is_some_and(|current| current.same_session(&session))
    {
        return Err(Error::conflict("学习通账号已变化"));
    }
    if kind == Kind::Exam
        && let Some(library) = inner.library.as_ref()
    {
        crate::reminders::cache_tasks(&app.db.lock(), &library.id, &value["items"])?;
    }
    let created = Instant::now();
    inner.task_lists.insert(
        kind,
        Listing {
            at: created,
            rows: value.clone(),
            tasks,
        },
    );
    let weak = std::sync::Arc::downgrade(app);
    tokio::spawn(async move {
        tokio::time::sleep(LINK_LIFETIME).await;
        if let Some(app) = weak.upgrade() {
            let mut inner = app.learning.inner.lock();
            if inner.task_lists.get(&kind).is_some_and(|v| v.at == created) {
                inner.task_lists.remove(&kind);
            }
        }
    });
    Ok(value)
}

pub(super) async fn open(
    State(app): State<App>,
    Path((key, id)): Path<(String, String)>,
) -> Result<Response> {
    let kind = Kind::parse(&key)?;
    if !super::valid_key(&id) {
        return Err(Error::invalid("任务入口无效"));
    }
    let inner = app.learning.inner.lock();
    let link = inner
        .task_lists
        .get(&kind)
        .filter(|v| v.at.elapsed() < LINK_LIFETIME)
        .and_then(|v| v.tasks.destination(&id))
        .map(|u| u.as_str())
        .unwrap_or(kind.source());
    Ok((
        StatusCode::FOUND,
        [
            (header::LOCATION, link),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
        ],
    )
        .into_response())
}
