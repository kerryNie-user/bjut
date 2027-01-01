use super::{
    Course,
    control::Control,
    store::{Inspection, Store},
};
use crate::{App, Error, Result, Value, db::Db, digest, json, now};
use chaoxing_sdk::{File as Resource, Materials, ScanSink};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
};
use uuid::Uuid;

fn hash(parts: &[&str]) -> String {
    digest(serde_json::to_vec(parts).expect("string list"))
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub course_id: String,
    pub course_name: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub folders: Vec<String>,
    // Signed links and extracted text are only valid for the current job.
    #[serde(skip)]
    pub remote: Option<Resource>,
    #[serde(skip)]
    pub text: Option<String>,
}
impl Item {
    pub fn new(
        c: &Course,
        path: &[String],
        id: impl Into<String>,
        name: String,
        version: impl Into<String>,
        remote: Option<Resource>,
    ) -> Self {
        Self {
            id: id.into(),
            course_id: c.id.clone(),
            course_name: c.name.clone(),
            name,
            version: version.into(),
            folders: path.to_vec(),
            remote,
            text: None,
        }
    }
    // Scanners own the work:/chapter: namespaces. Material folder names alone
    // cannot identify a category: a teacher can also upload a folder named 作业.
    pub fn kind(&self) -> &'static str {
        if self.id.starts_with("work:") {
            "homework"
        } else if self.id.starts_with("chapter:") {
            "chapters"
        } else {
            "materials"
        }
    }
    pub fn subfolders(&self) -> &[String] {
        match (self.kind(), self.folders.split_first()) {
            ("homework", Some((name, rest))) if name == "作业" => rest,
            ("chapters", Some((name, rest))) if name == "章节" => rest,
            _ => &self.folders,
        }
    }
    pub fn key(&self) -> String {
        hash(&[&self.course_id, &self.id, &self.version])
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct File {
    key: String,
    name: String,
    folders: Vec<String>,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_reason: Option<String>,
}
impl File {
    fn update(&mut self, inspection: &Inspection) {
        self.state = inspection.state.into();
        self.local_name = inspection.local_name();
        self.pending_reason = inspection.reason.map(str::to_string);
    }
}
// Keep the directory available offline. As with signed download URLs, the page
// text itself lives only in the current session and is never in the directory JSON.
#[derive(Clone, Serialize, Deserialize)]
pub struct Reading {
    pub key: String,
    pub section: String,
    pub folders: Vec<String>,
    #[serde(skip)]
    pub body: String,
}
impl Reading {
    // A text export is opt-in. The snapshot stores its identity, not the body.
    pub fn export(&self, course: &Course) -> Item {
        let title = self.folders.last().map(String::as_str).unwrap_or("章节");
        let title = title.chars().take(70).collect::<String>();
        Item::new(
            course,
            &self.folders,
            format!("chapter:{}:export", self.section),
            format!("{title}.txt"),
            &self.key,
            None,
        )
    }
}
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    checked_at: String,
    #[serde(default, rename = "folders", skip_serializing)]
    legacy_folders: Vec<Vec<String>>,
    #[serde(default)]
    readings: Vec<Reading>,
    files: Vec<File>,
    pub sources: HashMap<String, Item>,
}
#[derive(Serialize, Default, Clone)]
pub struct Check {
    pub missing: usize,
    pub readings: usize,
    pub downloaded: usize,
    pub unavailable: usize,
    pub checking: bool,
    pub failed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
}
impl Snapshot {
    fn migrate_chapters(&mut self) {
        if self.legacy_folders.is_empty() {
            return;
        }
        self.files.retain_mut(|file| {
            // Only the old chapter scanner created this extra level. An uploaded
            // file bearing the same name as the old text export remains a file.
            if file.folders.len() >= 3
                && file
                    .folders
                    .last()
                    .is_some_and(|v| re!(r"^第[1-9]\d*页(?: |$)").is_match(v))
            {
                file.folders.pop();
            }
            let Some(item) = self.sources.get(&file.key) else {
                return true;
            };
            if let Some(parts) = re!(r"^chapter:(\d+):\d+:text$").captures(&item.id)
                && item.name == "正文.txt"
                && super::valid_key(&item.version)
            {
                let section = parts[1].to_owned();
                if !self.readings.iter().any(|r| r.section == section) {
                    self.readings.push(Reading {
                        key: file.key.clone(),
                        section,
                        folders: file.folders.clone(),
                        body: String::new(),
                    });
                }
                self.sources.remove(&file.key);
                return false;
            }
            true
        });
        self.legacy_folders.clear();
    }

    fn summarize(&self) -> Check {
        let mut check = Check {
            revision: Some(Uuid::new_v4().to_string()),
            readings: self.readings.len(),
            ..Default::default()
        };
        for file in &self.files {
            match file.state.as_str() {
                "pending" => check.missing += 1,
                "unavailable" => check.unavailable += 1,
                _ => check.downloaded += 1,
            }
        }
        check
    }
}
pub struct Directory<'a> {
    pub app: &'a App,
    pub store: &'a Store,
    pub control: &'a Control,
    pub id: &'a str,
    snapshot: Snapshot,
    items: Vec<Item>,
}
impl<'a> Directory<'a> {
    pub fn new(app: &'a App, store: &'a Store, control: &'a Control, id: &'a str) -> Self {
        Self {
            app,
            store,
            control,
            id,
            snapshot: Snapshot::default(),
            items: vec![],
        }
    }
    pub fn reading(&mut self, section: String, folders: Vec<String>, body: String) {
        if !body.is_empty() {
            self.snapshot.readings.push(Reading {
                key: hash(&[self.id, &section, &body]),
                section,
                folders,
                body,
            });
        }
    }
    pub async fn add_files(
        &mut self,
        path: Vec<String>,
        excluded: Vec<String>,
        items: Vec<Item>,
    ) -> Result<()> {
        self.control.checkpoint().await?;
        let unavailable = excluded.len();
        for name in excluded {
            let i = self.snapshot.files.len().to_string();
            let mut parts: Vec<_> = path.iter().map(String::as_str).collect();
            parts.extend([&*name, &*i]);
            let key = format!("unavailable-{}", hash(&parts));
            self.snapshot.files.push(File {
                key,
                name,
                folders: path.clone(),
                state: "unavailable".into(),
                local_name: None,
                pending_reason: None,
            });
        }
        let mut missing = 0;
        let mut downloaded = 0;
        for item in items {
            let key = item.key();
            if self.snapshot.sources.contains_key(&key) {
                continue;
            }
            let result = self.control.run(self.store.inspect(&item)).await?;
            let mut file = File {
                key: key.clone(),
                name: item.name.clone(),
                folders: item.folders.clone(),
                state: String::new(),
                local_name: None,
                pending_reason: None,
            };
            file.update(&result);
            if result.state == "pending" {
                missing += 1
            } else {
                downloaded += 1
            }
            self.snapshot.files.push(file);
            self.snapshot.sources.insert(
                key,
                Item {
                    remote: None,
                    text: None,
                    ..item.clone()
                },
            );
            self.items.push(item);
        }
        let mut state = self.app.learning.inner.lock();
        state.job.unavailable += unavailable;
        if let Some(check) = state
            .library
            .as_mut()
            .and_then(|l| l.checks.get_mut(self.id))
        {
            check.missing += missing;
            check.downloaded += downloaded;
            check.unavailable += unavailable;
        }
        Ok(())
    }
    pub async fn save(mut self) -> Result<Vec<Item>> {
        self.control.checkpoint().await?;
        self.snapshot.checked_at = now();
        let mut state = self.app.learning.inner.lock();
        state.library.as_mut().ok_or_else(Error::internal)?.save(
            &self.app.db,
            self.id,
            self.snapshot,
        )?;
        Ok(self.items)
    }
}
pub(super) fn valid_limit(v: &Value) -> bool {
    v == "auto"
        || v.as_u64()
            .is_some_and(|n| n > 0 && usize::try_from(n).is_ok())
}

fn decode_preferences(raw: Option<&str>) -> Value {
    let data = raw
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .unwrap_or_default();
    // In v1 the UI persisted its initial value (3) and its former maximum (6)
    // even when only the content selection changed. Keep other explicit limits.
    let limit = match &data["concurrency"] {
        n if !valid_limit(n) => json!("auto"),
        n if data["version"] != 2 && matches!(n.as_u64(), Some(3 | 6)) => json!("auto"),
        n => n.clone(),
    };
    let scope = data["scope"]
        .as_str()
        .filter(|s| kinds(s).is_some())
        .unwrap_or("materials");
    let mut prefs = json!({"concurrency":limit,"scope":scope});
    if data.get("layout").is_some() {
        prefs["layout"] = json!(super::layout::Layout::from_preferences(&data));
    }
    prefs
}

#[cfg(test)]
#[test]
fn legacy_maximum_follows_selection_but_new_fixed_values_survive() {
    for n in [3, 6] {
        let old = json!({"concurrency":n,"scope":"all"}).to_string();
        assert_eq!(
            decode_preferences(Some(&old)),
            json!({"concurrency":"auto","scope":"all"})
        );
        let new = json!({"version":2,"concurrency":n,"scope":"all"}).to_string();
        assert_eq!(decode_preferences(Some(&new))["concurrency"], n);
    }
    assert_eq!(
        decode_preferences(Some(r#"{"concurrency":2}"#))["concurrency"],
        2
    );
}

pub struct Library {
    pub id: String,
    owner: String,
    pub checks: HashMap<String, Check>,
    snapshots: HashMap<String, Snapshot>,
    pub selected: Option<Vec<String>>,
    pub preferences: Value,
}
impl Library {
    pub fn open(db: &Db, phone: &str, root: &Path) -> Result<Self> {
        let owner = hash(&[phone]);
        let id = hash(&[phone, &root.to_string_lossy()]);
        let con = db.lock();
        let pref: Option<String> = con
            .query_row(
                "SELECT preferences FROM learning_preferences WHERE owner=?",
                [&owner],
                |r| r.get(0),
            )
            .optional()?;
        let sel: Option<String> = con
            .query_row(
                "SELECT course_ids FROM learning_selections WHERE owner=?",
                [&owner],
                |r| r.get(0),
            )
            .optional()?;
        let preferences = decode_preferences(pref.as_deref());
        let selected = sel.and_then(|s| serde_json::from_str(&s).ok());
        let mut query =
            con.prepare("SELECT course_id,directory FROM learning_directories WHERE library=?")?;
        let mut snapshots = HashMap::new();
        let mut checks = HashMap::new();
        for row in query.query_map([&id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })? {
            let (key, value) = row?;
            let mut snapshot: Snapshot = serde_json::from_str(&value)
                .map_err(|_| Error::invalid("学习通资料目录无法读取"))?;
            if key.ends_with(":chapters") {
                snapshot.migrate_chapters();
            }
            snapshot.legacy_folders.clear();
            checks.insert(key.clone(), snapshot.summarize());
            snapshots.insert(key, snapshot);
        }
        Ok(Self {
            id,
            owner,
            checks,
            snapshots,
            selected,
            preferences,
        })
    }
    pub fn downloaded(&self, courses: &[Course], only: Option<&str>) -> Vec<Item> {
        let mut items = Vec::new();
        for course in courses.iter().filter(|c| only.is_none_or(|id| id == c.id)) {
            for kind in kinds("all").unwrap() {
                let Some(s) = self.snapshots.get(&directory(&course.id, kind)) else {
                    continue;
                };
                items.extend(
                    s.files
                        .iter()
                        .filter(|f| f.state == "downloaded")
                        .filter_map(|f| s.sources.get(&f.key))
                        .cloned(),
                );
                items.extend(s.readings.iter().map(|r| r.export(course)));
            }
        }
        items
    }
    pub fn preferences(&mut self, db: &Db, value: Value) -> Result<()> {
        let mut stored = value.clone();
        stored["version"] = 2.into();
        db.lock().execute(
            "INSERT OR REPLACE INTO learning_preferences(owner,preferences) VALUES(?,?)",
            [&self.owner, &stored.to_string()],
        )?;
        self.preferences = value;
        Ok(())
    }
    pub fn select(&mut self, db: &Db, ids: Vec<String>) -> Result<()> {
        db.lock().execute(
            "INSERT OR REPLACE INTO learning_selections(owner,course_ids) VALUES(?,?)",
            [&self.owner, &serde_json::to_string(&ids)?],
        )?;
        self.selected = Some(ids);
        Ok(())
    }
    pub fn find(&self, directory: &str, key: &str) -> Option<&Item> {
        self.snapshots.get(directory)?.sources.get(key)
    }
    pub fn save(&mut self, db: &Db, id: &str, snapshot: Snapshot) -> Result<()> {
        let mut guard = db.lock();
        let tx = guard.transaction()?;
        tx.execute("INSERT OR REPLACE INTO learning_directories(library,course_id,directory) VALUES(?,?,?)",[&self.id,id,&serde_json::to_string(&snapshot)?])?;
        crate::changes::materials(
            &tx,
            &self.id,
            id,
            snapshot
                .sources
                .iter()
                .map(|(key, item)| (key, item.course_name.as_str())),
        )?;
        tx.commit()?;
        self.checks.insert(id.into(), snapshot.summarize());
        self.snapshots.insert(id.into(), snapshot);
        Ok(())
    }
    pub fn update(&mut self, db: &Db, id: &str, key: &str, status: &Inspection) -> Result<()> {
        let Some(snapshot) = self.snapshots.get_mut(id) else {
            return Ok(());
        };
        let Some(file) = snapshot.files.iter_mut().find(|f| f.key == key) else {
            return Ok(());
        };
        if file.state == status.state
            && file.local_name == status.local_name()
            && file.pending_reason.as_deref() == status.reason
        {
            return Ok(());
        }
        let old = file.clone();
        file.update(status);
        if let Err(e) = db.lock().execute(
            "UPDATE learning_directories SET directory=? WHERE library=? AND course_id=?",
            [&serde_json::to_string(&snapshot)?, &self.id, id],
        ) {
            if let Some(file) = snapshot.files.iter_mut().find(|f| f.key == key) {
                *file = old;
            }
            return Err(e.into());
        }
        let mut check = snapshot.summarize();
        check.failed = self.checks.get(id).is_some_and(|c| c.failed);
        self.checks.insert(id.to_string(), check);
        Ok(())
    }
    pub fn reading(&self, course: &str, key: &str) -> Option<&Reading> {
        self.snapshots
            .get(&directory(course, "chapters"))?
            .readings
            .iter()
            .find(|r| r.key == key)
    }
    pub fn cache_reading(&mut self, course: &str, key: &str, text: String) {
        if let Some(snapshot) = self.snapshots.get_mut(&directory(course, "chapters"))
            && let Some(reading) = snapshot.readings.iter_mut().find(|r| r.key == key)
        {
            reading.body = text;
        }
    }
    pub fn view(&self, course: &str, scope: &str) -> Result<Value> {
        let mut first: Option<&str> = None;
        let mut folders = BTreeSet::new();
        let mut readings = Vec::new();
        let mut files = Vec::new();
        for kind in kinds(scope).unwrap_or_default() {
            let Some(view) = self.snapshots.get(&directory(course, kind)) else {
                continue;
            };
            let grouped = scope != "materials" && *kind == "materials";
            first = Some(first.map_or(&view.checked_at, |v| v.min(&view.checked_at)));
            for reading in &view.readings {
                folders.insert(reading.folders.clone());
                readings.push(json!({"key":reading.key, "folders":reading.folders}));
            }
            for mut file in view.files.clone() {
                if grouped {
                    file.folders.insert(0, "资料".into())
                }
                if !file.folders.is_empty() {
                    folders.insert(file.folders.clone());
                }
                files.push(file);
            }
        }
        let at = first.ok_or_else(|| Error::new(404, "NOT_FOUND", "请先查询课程"))?;
        Ok(json!({"checkedAt":at,"folders":folders,"files":files,"readings":readings}))
    }
}
pub fn directory(course: &str, kind: &str) -> String {
    if kind == "materials" {
        course.into()
    } else {
        format!("{course}:{kind}")
    }
}
pub fn kinds(scope: &str) -> Option<&'static [&'static str]> {
    Some(match scope {
        "none" => &[],
        "materials" => &["materials"],
        "homework" => &["homework"],
        "chapters" => &["chapters"],
        "both" => &["materials", "homework"],
        "materials-chapters" => &["materials", "chapters"],
        "homework-chapters" => &["homework", "chapters"],
        "all" => &["materials", "homework", "chapters"],
        _ => return None,
    })
}

impl ScanSink for Directory<'_> {
    type Error = Error;
    async fn add(&mut self, page: Materials) -> Result<()> {
        let items = page
            .items
            .into_iter()
            .map(|file| Item {
                id: file.id.clone(),
                course_id: file.course_id.clone(),
                course_name: file.course_name.clone(),
                name: file.name.clone(),
                version: file.version.clone(),
                folders: file.folders.clone(),
                remote: Some(file),
                text: None,
            })
            .collect();
        self.add_files(page.path, page.unavailable, items).await
    }
    fn reading(&mut self, section: String, folders: Vec<String>, body: String) {
        Directory::reading(self, section, folders, body);
    }
}
