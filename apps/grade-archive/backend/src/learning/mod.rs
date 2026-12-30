mod content;
mod control;
mod credentials;
mod job;
mod layout;
mod library;
mod scan;
mod session;
mod store;
mod tasks;
mod terms;
#[cfg(test)]
mod tests;

use crate::{App, Error, Result, Value, error::Input, json, platform};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{get, post},
};
use control::Control;
use job::Job;
use library::{Library, directory, kinds};
use parking_lot::Mutex;
use scan::Course;
use serde::{Deserialize, Serialize};
use session::Session;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
};
use store::Store;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

pub struct Learning {
    dir: PathBuf,
    inner: Mutex<Inner>,
    operation: Arc<AsyncMutex<()>>,
}
#[derive(Default)]
struct Inner {
    root: PathBuf,
    account: String,
    saved: bool,
    login_error: String,
    vault_warning: Option<&'static str>,
    session: Option<Session>,
    task_lists: tasks::Lists,
    courses: Vec<Course>,
    labels: Vec<Value>,
    suggested: Vec<String>,
    library: Option<Library>,
    control: Option<Arc<Control>>,
    job: Job,
}
impl Inner {
    fn library(&self, id: &str) -> Result<&Library> {
        self.library
            .as_ref()
            .filter(|lib| lib.id == id)
            .ok_or_else(|| Error::conflict("学习通账号或目录已变化"))
    }
    fn store(&self, l: &Learning) -> Store {
        let layout = self
            .library
            .as_ref()
            .map(|lib| layout::Layout::from_preferences(&lib.preferences))
            .unwrap_or_default();
        Store::new(&l.dir, &self.root, &self.account).with_layout(layout.resolve(&self.labels))
    }
}
#[derive(Serialize, Deserialize)]
struct Credentials {
    phone: String,
    password: String,
}
impl Drop for Credentials {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.password.zeroize()
    }
}
impl Credentials {
    fn valid(&self) -> bool {
        re!(r"^1[0-9]{10}$").is_match(&self.phone)
            && !self.password.is_empty()
            && self.password.encode_utf16().count() <= 256
    }
}
impl Learning {
    pub fn active_library(&self) -> Option<String> {
        self.inner.lock().library.as_ref().map(|l| l.id.clone())
    }
    pub fn scanning(&self) -> bool {
        self.inner.lock().job.scanning()
    }
    pub fn busy(&self) -> bool {
        self.operation.try_lock().is_err() || self.inner.lock().control.is_some()
    }
    pub fn new(dir: PathBuf) -> Self {
        let root = std::fs::read(dir.join("downloads.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|cfg| cfg["root"].as_str().map(PathBuf::from))
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| platform::desktop().join("BJUT"));
        Self {
            dir,
            inner: Mutex::new(Inner {
                root,
                ..Default::default()
            }),
            operation: Default::default(),
        }
    }
    fn begin(&self) -> Result<OwnedMutexGuard<()>> {
        self.operation
            .clone()
            .try_lock_owned()
            .map_err(|_| Error::conflict("请等待当前操作完成"))
    }
    fn write(&self, file: &str, content: &[u8]) -> Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(0o700))?;
        }
        platform::atomic_write(&self.dir.join(file), content)
    }
}
async fn connect(
    app: &App,
    credentials: &Credentials,
    persist: bool,
    control: Arc<Control>,
) -> Result<Session> {
    let l = &app.learning;
    let session = Session::new(control.clone())?;
    session
        .login(&credentials.phone, &credentials.password)
        .await?;
    let list = scan::courses(&session).await?;
    control.checkpoint().await?;
    let (library, labels, suggested) = {
        let state = l.inner.lock();
        let new_account = state.account != credentials.phone || state.library.is_none();
        let library = if new_account {
            Some(Library::open(&app.db, &credentials.phone, &state.root)?)
        } else {
            None
        };
        let suggest = library
            .as_ref()
            .or(state.library.as_ref())
            .is_some_and(|lib| lib.selected.is_none());
        let (labels, suggested) = terms::labels(&list, &app.db, suggest)?;
        (library, labels, suggested)
    };
    if persist {
        l.save_login(credentials).await?;
    }
    let mut state = l.inner.lock();
    if persist {
        state.saved = true;
    }
    if library.is_some() {
        state.library = library;
        if state.control.is_none() {
            state.job = Job::default()
        }
    }
    if state.account != credentials.phone {
        state.task_lists.clear();
    }
    state.account = credentials.phone.clone();
    state.courses = list;
    state.labels = labels;
    state.suggested = suggested;
    state.session = Some(session.with_control(Default::default()));
    state.login_error.clear();
    Ok(session)
}
async fn reconnect(app: &App) -> Result<()> {
    let l = &app.learning;
    let result = async {
        let value = l.credentials().await?;
        l.inner.lock().saved = value.is_some();
        if let Some(credentials) = value {
            connect(app, &credentials, false, Arc::default()).await?;
        }
        Ok::<_, Error>(())
    }
    .await;
    if let Err(err) = &result {
        l.inner.lock().login_error = err.message.clone();
    }
    result
}
pub async fn refresh(app: App, task: crate::scheduler::Task) -> Result<()> {
    use crate::scheduler::Task::*;
    let _guard = app.learning.begin()?;
    if app.learning.inner.lock().control.is_some() {
        return Err(Error::conflict("学习通任务进行中"));
    }
    if task == Learning || app.learning.inner.lock().session.is_none() {
        reconnect(&app).await?;
    }
    if task != Learning {
        let kind = if task == Homework { "work" } else { "exam" };
        // A standalone retry can outlive the previous session. Only repeat the read.
        let read = || tasks::list(State(app.clone()), Input(json!({"kind":kind})));
        if let Err(e) = read().await {
            if e.code != "LEARNING_EXPIRED" {
                return Err(e);
            }
            reconnect(&app).await?;
            let _ = read().await?;
        }
    }
    Ok(())
}

pub async fn shutdown(app: &App) {
    if let Some(c) = &app.learning.inner.lock().control {
        c.stop.cancel()
    }
    let _guard = app.learning.operation.lock().await;
}

fn ok() -> Json<Value> {
    Json(json!({"ok":true}))
}
fn strict(body: &Value, fields: &[&str]) -> bool {
    body.as_object()
        .is_some_and(|o| o.keys().all(|k| fields.contains(&k.as_str())))
}
fn strings(v: &Value, max: usize) -> Option<Vec<String>> {
    let arr = v.as_array()?;
    if arr.len() > max {
        return None;
    }
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for v in arr {
        let s = v.as_str()?;
        if seen.insert(s) {
            items.push(s.into())
        }
    }
    Some(items)
}
fn valid_key(key: &str) -> bool {
    re!(r"^[a-f0-9]{64}$").is_match(key)
}
async fn status(State(app): State<App>) -> Json<Value> {
    let l = &app.learning;
    let state = l.inner.lock();
    let library = state.library.as_ref();
    let ids = library
        .and_then(|l| l.selected.as_ref())
        .unwrap_or(&state.suggested);
    let selected: Vec<_> = state
        .courses
        .iter()
        .filter(|c| ids.contains(&c.id))
        .map(|c| &c.id)
        .collect();
    let mut job = json!(&state.job);
    if let Some(control) = &state.control {
        job["state"] = control.state().into()
    }
    let busy = state.control.is_none() && l.operation.try_lock().is_err();
    let mut response = json!({
        "loggedIn": state.session.is_some(),
        "busy": busy,
        "saved": state.saved,
        "phone": state.account,
        "loginError": state.login_error,
        "courses": state.labels,
        "libraryId": "",
        "selectedCourseIds": selected,
        "root": state.root,
        "job": job,
        "checks": {}
    });
    if let Some(msg) = state.vault_warning {
        response["vaultWarning"] = msg.into();
    }
    if let Some(lib) = library {
        response["canSaveReading"] = true.into();
        response["preferences"] = lib.preferences.clone();
        response["libraryId"] = lib.id.clone().into();
        response["checks"] = json!(&lib.checks);
    }
    Json(response)
}
async fn settings(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let root = PathBuf::from(v["root"].as_str().unwrap_or("").trim());
    if !root.is_absolute() || root.to_string_lossy().contains('\0') {
        return Err(Error::invalid("请输入完整的绝对路径"));
    }
    let l = &app.learning;
    let _guard = l.begin()?;
    let mut state = l.inner.lock();
    let lib = if state.account.is_empty() {
        None
    } else {
        Some(Library::open(&app.db, &state.account, &root)?)
    };
    l.write(
        "downloads.json",
        &serde_json::to_vec(&json!({"root":root}))?,
    )?;
    state.root = root;
    state.library = lib;
    Ok(ok())
}
async fn preferences(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if !strict(&v, &["libraryId", "concurrency", "scope"])
        || !v["libraryId"].is_string()
        || (v.get("concurrency").is_none() && v.get("scope").is_none())
        || v.get("concurrency")
            .is_some_and(|n| !library::valid_limit(n))
        || v.get("scope")
            .is_some_and(|s| s.as_str().and_then(kinds).is_none())
    {
        return Err(Error::invalid("请选择有效的并发数和下载范围"));
    }
    let mut state = app.learning.inner.lock();
    let lib = state
        .library
        .as_mut()
        .filter(|l| v["libraryId"] == l.id)
        .ok_or_else(|| Error::conflict("学习通账号或目录已变化"))?;
    // Scope and concurrency are edited on separate pages. Merge only the submitted fields.
    let mut next = lib.preferences.clone();
    for key in ["concurrency", "scope"] {
        if let Some(value) = v.get(key) {
            next[key] = value.clone();
        }
    }
    lib.preferences(&app.db, next)?;
    Ok(ok())
}
async fn selection(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请选择有效的课程");
    if !strict(&v, &["libraryId", "courseIds"]) || !v["libraryId"].is_string() {
        return Err(invalid());
    }
    let ids = strings(&v["courseIds"], 1000).ok_or_else(invalid)?;
    let _guard = app.learning.begin()?;
    let mut state = app.learning.inner.lock();
    let changed = || Error::conflict("课程列表已变化，请刷新后再选择");
    if ids
        .iter()
        .any(|id| !state.courses.iter().any(|c| c.id == *id))
    {
        return Err(changed());
    }
    state
        .library
        .as_mut()
        .filter(|l| v["libraryId"] == l.id)
        .ok_or_else(changed)?
        .select(&app.db, ids)?;
    Ok(ok())
}
async fn materials(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>> {
    let state = app.learning.inner.lock();
    let invalid = || Error::new(404, "NOT_FOUND", "请重新选择课程");
    let id = query.get("courseId").ok_or_else(invalid)?;
    let lib = state
        .library(query.get("libraryId").ok_or_else(invalid)?)
        .map_err(|_| invalid())?;
    let scope = query
        .get("scope")
        .map(String::as_str)
        .unwrap_or("materials");
    if !state.courses.iter().any(|c| &c.id == id) || kinds(scope).is_none_or(|s| s.is_empty()) {
        return Err(invalid());
    }
    Ok(Json(lib.view(id, scope)?))
}
async fn reading(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请选择有效的章节");
    if !strict(&v, &["key", "courseId", "libraryId"]) {
        return Err(invalid());
    }
    let key = v["key"]
        .as_str()
        .filter(|s| valid_key(s))
        .ok_or_else(invalid)?;
    let id = v["courseId"].as_str().ok_or_else(invalid)?;
    let library = v["libraryId"].as_str().ok_or_else(invalid)?;
    let l = &app.learning;
    let (session, course, section) = {
        let state = l.inner.lock();
        let course = state
            .courses
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(invalid)?;
        let entry = state
            .library(library)?
            .reading(id, key)
            .ok_or_else(invalid)?;
        if !entry.body.is_empty() {
            return Ok(Json(json!({"text":entry.body})));
        }
        let session = state
            .session
            .clone()
            .ok_or_else(|| Error::invalid("请先登录学习通"))?;
        (session, course.clone(), entry.section.clone())
    };
    let _guard = l.begin()?;
    let body = content::read_section(&session, &course, &section).await?;
    let mut state = l.inner.lock();
    let lib = state
        .library
        .as_mut()
        .filter(|lib| lib.id == library)
        .ok_or_else(invalid)?;
    if lib.reading(id, key).is_none() {
        return Err(invalid());
    }
    lib.cache_reading(id, key, body.clone());
    Ok(Json(json!({"text":body})))
}
async fn save_reading(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请选择有效的章节");
    if !strict(&v, &["key", "courseId", "libraryId"]) {
        return Err(invalid());
    }
    let key = v["key"]
        .as_str()
        .filter(|s| valid_key(s))
        .ok_or_else(invalid)?;
    let id = v["courseId"].as_str().ok_or_else(invalid)?;
    let library = v["libraryId"].as_str().ok_or_else(invalid)?;
    let learning = &app.learning;
    let _guard = learning.begin()?;
    let (item, store, session) = {
        let state = learning.inner.lock();
        let course = state
            .courses
            .iter()
            .find(|c| c.id == id)
            .ok_or_else(invalid)?;
        let entry = state
            .library(library)?
            .reading(id, key)
            .ok_or_else(invalid)?;
        if entry.body.is_empty() {
            return Err(Error::conflict("请先重新打开章节正文"));
        }
        let mut item = entry.export(course);
        item.text = Some(format!("{}\n", entry.body));
        let session = state
            .session
            .clone()
            .ok_or_else(|| Error::invalid("请先登录学习通"))?;
        (item, state.store(learning), session)
    };
    let (saved, _) = store.download(&item, &session).await?;
    Ok(Json(json!({"ok":true,"saved":saved})))
}
async fn action(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let invalid = || Error::invalid("请选择有效的资料和操作");
    let key = v["key"]
        .as_str()
        .filter(|s| valid_key(s))
        .ok_or_else(invalid)?;
    let course = v["courseId"].as_str().ok_or_else(invalid)?;
    let library_id = v["libraryId"].as_str().ok_or_else(invalid)?;
    let action = v["action"].as_str().ok_or_else(invalid)?;
    if !matches!(action, "mark" | "link" | "reset" | "reveal")
        || !strict(&v, &["libraryId", "courseId", "key", "action"])
    {
        return Err(invalid());
    }
    let l = &app.learning;
    let _guard = l.begin()?;
    let (store, id, item) = {
        let state = l.inner.lock();
        let library = state.library(library_id)?;
        let changed = || Error::conflict("资料已变化，请重新查询");
        if !state.courses.iter().any(|c| c.id == course) {
            return Err(changed());
        }
        let (id, item) = kinds("all")
            .unwrap()
            .iter()
            .find_map(|k| {
                let id = directory(course, k);
                library.find(&id, key).map(|item| (id, item.clone()))
            })
            .ok_or_else(changed)?;
        (state.store(l), id, item)
    };
    let update = |status: &store::Inspection| {
        l.inner
            .lock()
            .library
            .as_mut()
            .ok_or_else(Error::internal)?
            .update(&app.db, &id, key, status)
    };
    let before = store.inspect(&item).await?;
    update(&before)?;
    match action {
        "reveal" => {
            let path = before
                .path
                .ok_or_else(|| Error::conflict("本机文件已移动或更改，请重新指定"))?;
            store::reveal(&path).await?;
            return Ok(ok());
        }
        "reset" => store.reset(&item)?,
        _ if before.state == "downloaded" => return Err(Error::conflict("该文件已经下载")),
        "mark" => store.mark(&item)?,
        _ => {
            let Some(path) = store::choose().await? else {
                return Ok(Json(json!({"ok":true,"cancelled":true})));
            };
            store.link(&item, &path).await?
        }
    }
    update(&store.inspect(&item).await?)?;
    Ok(ok())
}
async fn login(State(app): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let value = serde_json::from_value::<Credentials>(v)
        .ok()
        .filter(Credentials::valid)
        .ok_or_else(|| Error::invalid("请输入正确的手机号和密码"))?;
    let _guard = app.learning.begin()?;
    connect(&app, &value, true, Arc::default())
        .await
        .map_err(|e| Error::invalid(e.message))?;
    app.reschedule.notify_one();
    Ok(ok())
}
async fn restore(State(app): State<App>) -> Result<Json<Value>> {
    let _guard = app.learning.begin()?;
    if let Err(e) = reconnect(&app).await {
        return Err(Error::invalid(e.message));
    }
    Ok(ok())
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/learning", get(status))
        .route("/api/learning/tasks", post(tasks::list))
        .route("/api/learning/tasks/{kind}/{id}", get(tasks::open))
        .route("/api/learning/settings", post(settings))
        .route("/api/learning/preferences", post(preferences))
        .route("/api/learning/layout", post(layout::save))
        .route("/api/learning/selection", post(selection))
        .route("/api/learning/materials", get(materials).post(action))
        .route("/api/learning/reading", post(reading))
        .route("/api/learning/reading/save", post(save_reading))
        .route("/api/learning/login", post(login))
        .route("/api/learning/restore", post(restore))
        .route("/api/learning/download", post(job::download))
        .route("/api/learning/pause", post(job::pause))
        .route("/api/learning/resume", post(job::resume))
        .route("/api/learning/cancel", post(job::cancel))
}
