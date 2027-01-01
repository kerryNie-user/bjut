use super::{
    Control, Course, Session, Store, connect, directory, kinds,
    library::{Check, Directory, Item},
    ok, strict, strings, valid_key,
};
use crate::{App, Error, Result, Value, error::Input};
use axum::{Json, extract::State, http::StatusCode};
use futures_util::{StreamExt, stream};
use serde::Serialize;
use std::{collections::HashSet, sync::Arc};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    state: &'static str,
    phase: &'static str,
    mode: &'static str,
    concurrency: usize,
    active_courses: Vec<String>,
    scanned_courses: usize,
    total_courses: usize,
    total: usize,
    processed: usize,
    downloaded: usize,
    skipped: usize,
    pub unavailable: usize,
    course: String,
    file: String,
    errors: Vec<String>,
}
impl Job {
    pub(super) fn scanning(&self) -> bool {
        self.state == "running" && self.phase == "scanning"
    }
}
impl Default for Job {
    fn default() -> Self {
        Self {
            state: "idle",
            phase: "idle",
            mode: "download",
            concurrency: 0,
            active_courses: Vec::new(),
            scanned_courses: 0,
            total_courses: 0,
            total: 0,
            processed: 0,
            downloaded: 0,
            skipped: 0,
            unavailable: 0,
            course: String::new(),
            file: String::new(),
            errors: vec![],
        }
    }
}
struct Plan {
    selected: Vec<Course>,
    scope: &'static [&'static str],
    check: bool,
    requested: HashSet<String>,
    concurrency: usize,
}
impl Plan {
    fn parse(app: &App, body: &Value) -> Result<Self> {
        let invalid = || Error::invalid("请选择课程，并使用自动或正整数并发数");
        if !strict(
            body,
            &[
                "scope",
                "checkOnly",
                "libraryId",
                "itemKey",
                "itemKeys",
                "concurrency",
                "courseIds",
            ],
        ) {
            return Err(invalid());
        }
        let scope = match body.get("scope") {
            None => kinds("materials"),
            Some(s) => s.as_str().and_then(kinds),
        }
        .filter(|s| !s.is_empty())
        .ok_or_else(invalid)?;
        let ids = strings(&body["courseIds"], 1000)
            .filter(|v| !v.is_empty())
            .ok_or_else(invalid)?;
        let check = match body.get("checkOnly") {
            Some(v) => v.as_bool().ok_or_else(invalid)?,
            None => false,
        };
        if body.get("libraryId").is_some_and(|s| !s.is_string()) {
            return Err(invalid());
        }
        let keys = match (body.get("itemKey"), body.get("itemKeys")) {
            (Some(_), Some(_)) => return Err(Error::invalid("请选择一种下载方式")),
            (Some(k), None) => vec![k.as_str().ok_or_else(invalid)?.to_owned()],
            (None, Some(keys)) => strings(keys, 10000)
                .filter(|s| !s.is_empty())
                .ok_or_else(invalid)?,
            (None, None) => vec![],
        };
        if keys.iter().any(|k| !valid_key(k)) {
            return Err(invalid());
        }
        let state = app.learning.inner.lock();
        let selected: Vec<_> = state
            .courses
            .iter()
            .filter(|c| ids.contains(&c.id))
            .cloned()
            .collect();
        if selected.len() != ids.len() {
            return Err(Error::invalid("课程列表已变化，请重新登录"));
        }
        let library = state
            .library
            .as_ref()
            .filter(|l| body.get("libraryId").is_none_or(|id| id == &l.id))
            .ok_or_else(|| Error::conflict("学习通账号或下载目录已变化，请刷新"))?;
        let limit = body
            .get("concurrency")
            .unwrap_or(&library.preferences["concurrency"]);
        if !super::library::valid_limit(limit) {
            return Err(invalid());
        }
        let concurrency = limit
            .as_u64()
            .map_or(selected.len(), |n| selected.len().min(n as usize));
        if !keys.is_empty()
            && (check
                || selected.len() != 1
                || body.get("libraryId").is_none()
                || keys.iter().any(|key| {
                    !scope.iter().any(|kind| {
                        library
                            .find(&directory(&selected[0].id, kind), key)
                            .is_some()
                    })
                }))
        {
            return Err(Error::conflict("请重新选择要下载的文件"));
        }
        Ok(Self {
            selected,
            scope,
            check,
            requested: keys.into_iter().collect(),
            concurrency,
        })
    }
    async fn run(&self, app: &App, control: &Arc<Control>) -> Result<()> {
        let l = &app.learning;
        control.checkpoint().await?;
        let session = if let Some(credentials) = l.credentials().await? {
            if credentials.phone != l.inner.lock().account {
                return Err(Error::conflict("学习通账号已变化，请重新登录"));
            }
            connect(app, &credentials, false, control.clone()).await?
        } else {
            l.inner
                .lock()
                .session
                .as_ref()
                .ok_or_else(|| Error::invalid("请先在设置中保存学习通账号"))?
                .with_policy(Some(control.clone()))
        };
        control.checkpoint().await?;
        let (store, active) = {
            let mut state = l.inner.lock();
            let next = self
                .selected
                .iter()
                .map(|c| {
                    state
                        .courses
                        .iter()
                        .find(|n| c.id == n.id)
                        .cloned()
                        .ok_or_else(|| {
                            Error::conflict(format!("课程列表已变化：{}，请重新选择课程", c.name))
                        })
                })
                .collect::<Result<Vec<_>>>()?;
            state.job.phase = "scanning";
            (state.store(l), next)
        };
        let mut workers = stream::iter(
            active
                .iter()
                .map(|c| self.course(app, &session, &store, c, control))
                .collect::<Vec<_>>(),
        )
        .buffer_unordered(self.concurrency);
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        while let Some(result) = workers.next().await {
            if let Ok(batch) = result {
                for (dir, item) in batch {
                    if seen.insert(item.key()) {
                        items.push((dir, item));
                    }
                }
            } else if !control.stop.is_cancelled() {
                result?;
            }
        }
        control.checkpoint().await?;
        {
            let mut state = l.inner.lock();
            let job = &mut state.job;
            job.total = items.len();
            if self.check {
                job.phase = "checked";
                return Ok(());
            }
            if items.len() < self.requested.len() && job.errors.is_empty() {
                job.errors.push("所选文件已被移除或更新，请重新选择".into());
            }
            job.phase = "downloading";
        }
        // Publish serially so equally named attachments cannot race.
        for (id, item) in items {
            control.checkpoint().await?;
            {
                let mut state = l.inner.lock();
                state.job.course = store.course_name(&item.course_id, &item.course_name);
                state.job.file = item.name.clone();
                state.job.active_courses = vec![state.job.course.clone()];
            }
            let result = control
                .run(store.download_until(&item, &session, Some(&control.stop)))
                .await;
            let mut state = l.inner.lock();
            match result {
                Ok((saved, status)) => {
                    if saved {
                        state.job.downloaded += 1
                    } else {
                        state.job.skipped += 1
                    }
                    if let Some(lib) = state.library.as_mut() {
                        lib.update(&app.db, &id, &item.key(), &status)?;
                    }
                }
                Err(e) if control.stop.is_cancelled() => return Err(e),
                Err(e) => state.job.errors.push(format!(
                    "{} / {}：{}",
                    store.course_name(&item.course_id, &item.course_name),
                    item.name,
                    e.message
                )),
            }
            state.job.processed += 1;
        }
        control.checkpoint().await
    }
    async fn course(
        &self,
        app: &App,
        session: &Session,
        store: &Store,
        c: &Course,
        control: &Control,
    ) -> Result<Vec<(String, Item)>> {
        control.checkpoint().await?;
        let l = &app.learning;
        let display = store.course_name(&c.id, &c.name);
        {
            let mut state = l.inner.lock();
            state.job.course = display.clone();
            state.job.active_courses.push(display.clone());
        }
        let mut items = Vec::new();
        for &kind in self.scope {
            control.checkpoint().await?;
            let id = directory(&c.id, kind);
            let old = {
                let mut state = l.inner.lock();
                let lib = state.library.as_mut().ok_or_else(Error::internal)?;
                if !self.requested.is_empty()
                    && !self
                        .requested
                        .iter()
                        .any(|key| lib.find(&id, key).is_some())
                {
                    continue;
                }
                let revision = lib.checks.get(&id).and_then(|c| c.revision.clone());
                lib.checks.insert(
                    id.clone(),
                    Check {
                        checking: true,
                        revision,
                        ..Default::default()
                    },
                )
            };
            let mut dir = Directory::new(app, store, control, &id);
            let result = async {
                use chaoxing_sdk::ContentKind;
                let section = match kind {
                    "materials" => ContentKind::Materials,
                    "homework" => ContentKind::Homework,
                    "chapters" => ContentKind::Chapters,
                    _ => return Err(Error::invalid("请选择要查询的内容")),
                };
                session.scan(c, section, &mut dir).await?;
                dir.save().await
            }
            .await;
            let mut state = l.inner.lock();
            match result {
                Ok(records) => {
                    for item in records {
                        if self.requested.is_empty() || self.requested.contains(&item.key()) {
                            state.job.total += 1;
                            items.push((id.clone(), item));
                        }
                    }
                }
                Err(e) => {
                    let mut check = old.unwrap_or_default();
                    check.failed = true;
                    check.checking = false;
                    if let Some(lib) = state.library.as_mut() {
                        lib.checks.insert(id, check);
                    }
                    if control.stop.is_cancelled() {
                        return Err(e);
                    }
                    let label = match kind {
                        "homework" => "作业",
                        "chapters" => "章节",
                        _ => "",
                    };
                    state
                        .job
                        .errors
                        .push(format!("{display}{label}：{}", e.message));
                }
            }
        }
        let mut state = l.inner.lock();
        state.job.scanned_courses += 1;
        if let Some(pos) = state.job.active_courses.iter().position(|n| n == &display) {
            state.job.active_courses.remove(pos);
        }
        Ok(items)
    }
}
pub async fn download(
    State(app): State<App>,
    Input(body): Input,
) -> Result<(StatusCode, Json<Value>)> {
    let guard = app
        .learning
        .begin()
        .map_err(|_| Error::conflict("已有操作正在进行，请先继续或取消当前任务"))?;
    let plan = Plan::parse(&app, &body)?;
    let control = Arc::new(Control::default());
    {
        let mut state = app.learning.inner.lock();
        state.job = Job {
            state: "running",
            phase: "connecting",
            mode: if plan.check { "check" } else { "download" },
            total_courses: plan.selected.len(),
            concurrency: plan.concurrency,
            ..Default::default()
        };
        state.control = Some(control.clone());
    }
    tokio::spawn(async move {
        let result = plan.run(&app, &control).await;
        let mut state = app.learning.inner.lock();
        let job = &mut state.job;
        job.state = if control.stop.is_cancelled() {
            "cancelled"
        } else if let Err(err) = result {
            job.errors.push(err.message);
            "failed"
        } else if job.errors.is_empty() {
            "completed"
        } else {
            "partial"
        };
        job.active_courses.clear();
        job.file.clear();
        state.control = None;
        drop(guard);
    });
    Ok((StatusCode::ACCEPTED, ok()))
}
pub async fn pause(State(app): State<App>) -> Result<Json<Value>> {
    let state = app.learning.inner.lock();
    let control = state
        .control
        .as_ref()
        .filter(|c| !c.stop.is_cancelled())
        .ok_or_else(|| Error::conflict("当前没有可暂停的任务"))?;
    control.pause(true);
    Ok(ok())
}
pub async fn resume(State(app): State<App>) -> Result<Json<Value>> {
    let state = app.learning.inner.lock();
    let control = state
        .control
        .as_ref()
        .filter(|c| matches!(c.state(), "paused" | "pausing"))
        .ok_or_else(|| Error::conflict("当前没有已暂停的任务"))?;
    control.pause(false);
    Ok(ok())
}
pub async fn cancel(State(app): State<App>) -> Json<Value> {
    if let Some(c) = &app.learning.inner.lock().control {
        c.stop.cancel()
    }
    ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json;

    #[test]
    fn concurrency_follows_distinct_requested_courses_and_respects_manual_limit() {
        let (tmp, app) = crate::tests::fixture();
        let mut state = app.learning.inner.lock();
        let lib = super::super::library::Library::open(&app.db, "demo", tmp.path()).unwrap();
        let id = lib.id.clone();
        state.library = Some(lib);
        state.courses = (1..=12)
            .map(|i| {
                let mut course = super::super::tests::course();
                course.id = i.to_string();
                course
            })
            .collect();
        let ids: Vec<_> = state.courses.iter().map(|c| c.id.clone()).collect();
        drop(state);
        let make =
            |ids: &[String]| Plan::parse(&app, &json!({"libraryId":id,"courseIds":ids})).unwrap();
        assert_eq!(make(&ids).concurrency, 12);
        assert_eq!(make(&ids[..7]).concurrency, 7);
        assert_eq!(make(&["1".into(), "2".into(), "2".into()]).concurrency, 2);
        app.learning
            .inner
            .lock()
            .library
            .as_mut()
            .unwrap()
            .preferences["concurrency"] = 4.into();
        assert_eq!(make(&ids).concurrency, 4);
        assert_eq!(make(&ids[..1]).concurrency, 1);
    }
}
