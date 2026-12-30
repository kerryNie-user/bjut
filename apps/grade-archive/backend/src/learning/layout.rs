use super::{library::Item, store::safe_name};
use crate::{App, Error, Result, Value, error::Input, json};
use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Folders {
    materials: String,
    homework: String,
    chapters: String,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CourseNames {
    name: String,
    folders: Folders,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Layout {
    folders: Folders,
    courses: HashMap<String, CourseNames>,
}

// Empty fields inherit their parent. A custom value must be a single portable
// component, never a relative path or a name that would silently be shortened.
fn component(name: &mut String) -> Result<()> {
    if name.is_empty() {
        return Ok(());
    }
    let normalized: String = name.trim().nfc().collect();
    if normalized.is_empty()
        || normalized != safe_name(&normalized)
        || normalized.chars().any(char::is_control)
    {
        return Err(Error::invalid(
            "请输入有效的文件夹名称，不能包含路径或特殊字符",
        ));
    }
    *name = normalized;
    Ok(())
}

fn inherit(value: &str, default: &str) -> String {
    if value.is_empty() { default } else { value }.to_owned()
}
impl Folders {
    fn validate(&mut self) -> Result<()> {
        component(&mut self.materials)?;
        component(&mut self.homework)?;
        component(&mut self.chapters)
    }
    fn resolved(&self, defaults: &Self) -> Self {
        Self {
            materials: inherit(&self.materials, &defaults.materials),
            homework: inherit(&self.homework, &defaults.homework),
            chapters: inherit(&self.chapters, &defaults.chapters),
        }
    }
    fn distinct(&self) -> bool {
        let names = [&self.materials, &self.homework, &self.chapters].map(|n| n.to_lowercase());
        names[0] != names[1] && names[0] != names[2] && names[1] != names[2]
    }
}

impl Layout {
    pub fn from_preferences(prefs: &Value) -> Self {
        let Some(mut layout) = prefs
            .get("layout")
            .and_then(|v| serde_json::from_value::<Self>(v.clone()).ok())
        else {
            return Self::default();
        };
        if layout.validate().is_ok() {
            layout
        } else {
            Self::default()
        }
    }
    fn defaults(&self) -> Folders {
        self.folders.resolved(&Folders {
            materials: "资料".into(),
            homework: "作业".into(),
            chapters: "章节".into(),
        })
    }
    fn validate(&mut self) -> Result<()> {
        self.folders.validate()?;
        let defaults = self.defaults();
        if !defaults.distinct() {
            return Err(Error::invalid("资料、作业和章节需要使用不同的目录名"));
        }
        for names in self.courses.values_mut() {
            component(&mut names.name)?;
            names.folders.validate()?;
            if !names.folders.resolved(&defaults).distinct() {
                return Err(Error::invalid("课程的三个子目录不能重名"));
            }
        }
        Ok(())
    }
    pub fn name<'a>(&'a self, id: &str, original: &'a str) -> &'a str {
        self.courses
            .get(id)
            .map(|v| v.name.as_str())
            .filter(|n| !n.is_empty())
            .unwrap_or(original)
    }
    pub fn resolve(mut self, labels: &[Value]) -> Self {
        // Use the same disambiguated class names as the library in the UI.
        for label in labels {
            if let (Some(id), Some(title)) = (label["id"].as_str(), label["name"].as_str()) {
                let names = self.courses.entry(id.to_owned()).or_default();
                if names.name.is_empty() {
                    names.name = title.to_owned();
                }
            }
        }
        self
    }
    pub fn folders(&self, item: &Item) -> (String, String) {
        let name = self.name(&item.course_id, &item.course_name);
        let mut dirs = self.defaults();
        if let Some(names) = self.courses.get(&item.course_id) {
            dirs = names.folders.resolved(&dirs);
        }
        let folder = match item.kind() {
            "homework" => dirs.homework,
            "chapters" => dirs.chapters,
            _ => dirs.materials,
        };
        (safe_name(name), safe_name(&folder))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Edit {
    library_id: String,
    course_id: Option<String>,
    name: Option<String>,
    folders: Folders,
    #[serde(default)]
    organize: bool,
}

pub(super) async fn save(State(app): State<App>, Input(input): Input) -> Result<Json<Value>> {
    let edit: Edit = serde_json::from_value(input).map_err(|_| Error::invalid("请检查目录设置"))?;
    let learning = &app.learning;
    let _guard = learning.begin()?;
    let (store, items) = {
        let mut state = learning.inner.lock();
        let library = state.library(&edit.library_id)?;
        let mut prefs = library.preferences.clone();
        let mut layout = Layout::from_preferences(&prefs);
        if let Some(id) = &edit.course_id {
            if !state.courses.iter().any(|c| c.id == *id) {
                return Err(Error::conflict("课程列表已变化，请重新选择"));
            }
            let names = CourseNames {
                name: edit.name.unwrap_or_default(),
                folders: edit.folders,
            };
            if names == CourseNames::default() {
                layout.courses.remove(id);
            } else {
                layout.courses.insert(id.clone(), names);
            }
        } else {
            if edit.name.is_some() {
                return Err(Error::invalid("请先选择课程"));
            }
            layout.folders = edit.folders;
        }
        layout.validate()?;
        if let Some(id) = &edit.course_id {
            let label = state
                .labels
                .iter()
                .find(|c| c["id"] == *id)
                .ok_or_else(Error::internal)?;
            let folder =
                safe_name(layout.name(id, label["name"].as_str().unwrap_or(""))).to_lowercase();
            if state.labels.iter().any(|other| {
                let key = other["id"].as_str().unwrap_or("");
                key != id
                    && safe_name(layout.name(key, other["name"].as_str().unwrap_or("")))
                        .to_lowercase()
                        == folder
            }) {
                return Err(Error::invalid("另一门课程已在使用这个目录名"));
            }
        }
        let items = if edit.organize {
            library.downloaded(&state.courses, edit.course_id.as_deref())
        } else {
            vec![]
        };
        prefs["layout"] = json!(layout);
        state
            .library
            .as_mut()
            .ok_or_else(Error::internal)?
            .preferences(&app.db, prefs)?;
        (state.store(learning), items)
    };
    let (mut moved, mut skipped) = (0, 0);
    for item in items {
        match store.organize(&item).await {
            Ok(true) => moved += 1,
            Ok(false) => (),
            Err(_) => skipped += 1,
        }
    }
    Ok(Json(json!({"ok":true,"moved":moved,"skipped":skipped})))
}
