use super::{Session, require_same_account, session};
use crate::{
    App, Error, Result, Value,
    error::Input,
    json, now,
    transport::{attr, selector, string, text},
};
use axum::{Json, extract::State};
use scraper::Html;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc, time::Instant};

const HOME: &str = "/xsxy/xsxyqk_cxXsxyqkIndex.html?echarts=1&gnmkdm=N105515";

#[derive(Serialize, Debug)]
struct Group {
    id: String,
    parent: String,
    name: String,
    earned: f64,
    required: f64,
    passed: bool,
    leaf: bool,
    #[serde(skip)]
    course_list: bool,
}

pub(super) struct Snapshot {
    scope: String,
    owner: String,
    fetched: Instant,
    session: Session,
    groups: Vec<Group>,
    profile: Value,
    checked_at: String,
}

fn admission(raw: &str) -> Option<&str> {
    let value = raw.trim().trim_end_matches('级').trim();
    re!(r"^20[0-9]{2}$").is_match(value).then_some(value)
}
fn complete_profile(profile: &mut Value, student: &Value, user: &str) {
    if user.is_empty() || string(&student["XH"]) != user {
        return;
    }
    let year = ["NJDM_ID", "NJMC"]
        .iter()
        .map(|k| string(&student[*k]))
        .find(|v| admission(v).is_some());
    let major = string(&student["ZYMC"]);
    // A transfer or change of cohort must not silently combine two identities.
    if let Some(incoming) = year.as_deref().and_then(admission)
        && profile["year"].as_str().is_some_and(|v| v != incoming)
    {
        return;
    }
    if !major.is_empty() && profile["major"].as_str().is_some_and(|v| v != major) {
        return;
    }
    if profile["year"].is_null() {
        profile["year"] = json!(year.as_deref().and_then(admission))
    }
    if profile["major"].is_null() && !major.is_empty() {
        profile["major"] = json!(major)
    }
}
fn parse(raw: &str, user: &str) -> Result<(Vec<Group>, Value)> {
    let doc = Html::parse_document(raw);
    if user.is_empty() || attr(&doc, "#xh_id", "value") != Some(user) {
        return Err(Error::parse());
    }
    let info = |field: &str| attr(&doc, field, "value").filter(|s| !s.is_empty());
    let profile =
        json!({"year": info("#njmc, #njdm_id").and_then(admission),"major": info("#zymc")});
    // 正方把同一个节点嵌入多份显示模板。只取含认定学分的完整版本，不执行网站脚本。
    let mut seen = HashSet::new();
    let mut groups = Vec::new();
    for script in doc.select(&selector("script:not([src])")) {
        let js = text(script);
        for block in js.split("<li id='li").skip(1) {
            let Some(tag) = re!(r"^([\w-]{1,80})'[^>]*?fxfyqjd_id='([\w-]*)'").captures(block)
            else {
                continue;
            };
            if seen.contains(&tag[1]) {
                continue;
            }
            let Some(c) = re!(r#"xfyqjd_id='([\w-]+)'\s+jdkcsx='(\d*)'[^>]*?sfmjd='([01])'\s*>\s*<p[^>]*?\byxxf='([\d.]+)'\s+yqzdxf='([\d.]+)'\s+sftg='([01])'\s*>(?:["\s+]*)([^"<>\\\n&]+)"#).captures(block) else {continue};
            if tag[1] != c[1] {
                continue;
            }
            let name = c[7].trim();
            if name.is_empty() || name.starts_with('$') {
                continue;
            }
            let number = |s: &str| {
                s.parse::<f64>()
                    .ok()
                    .filter(|v| v.is_finite() && *v >= 0.)
                    .ok_or_else(Error::parse)
            };
            let id = c[1].to_owned();
            seen.insert(id.clone());
            groups.push(Group {
                id,
                parent: tag[2].to_owned(),
                name: name.to_owned(),
                earned: number(&c[4])?,
                required: number(&c[5])?,
                passed: &c[6] == "1",
                leaf: &c[3] == "1",
                course_list: &c[2] == "1",
            })
        }
    }
    if !groups
        .iter()
        .any(|g| g.parent.is_empty() && (g.name.contains("主修") || g.name.contains("辅修")))
        || !groups.iter().any(|g| g.leaf)
        || groups
            .iter()
            .any(|g| !g.parent.is_empty() && !seen.contains(&g.parent))
    {
        return Err(Error::new(
            502,
            "PLAN_UNAVAILABLE",
            "教务暂未返回完整的本科培养方案",
        ));
    }
    // Every node needs an acyclic path to a root. A partial tree could hide requirements.
    let mut roots: HashSet<&str> = groups
        .iter()
        .filter(|g| g.parent.is_empty())
        .map(|g| g.id.as_str())
        .collect();
    loop {
        let before = roots.len();
        for g in &groups {
            if roots.contains(g.parent.as_str()) {
                roots.insert(g.id.as_str());
            }
        }
        if before == roots.len() {
            break;
        }
    }
    if roots.len() != groups.len()
        || groups
            .iter()
            .any(|g| g.leaf && groups.iter().any(|other| other.parent == g.id))
    {
        return Err(Error::parse());
    }
    Ok((groups, profile))
}

fn status(row: &Value) -> &'static str {
    if string(&row["MAXCJ"]) == "未开放" {
        return "在修";
    }
    match string(&row["XDZT"]).as_str() {
        "1" => "在修",
        "2" => "未通过",
        "3" => "未修",
        "4" | "21" => "已修",
        "5" => "校内被替代",
        "6" => "校内替代",
        "7" => "校内课程替代节点",
        "8" => "校外替代或认定",
        "9" => "校内被认定",
        "10" => "学业预警不审核",
        _ => "待核实",
    }
}

async fn courses(s: &Snapshot, group: &Group) -> Result<Vec<Value>> {
    let path = if group.course_list {
        "/xsxy/xsxyqk_cxJxzxjhxfyqKcxx.html?gnmkdm=N105515"
    } else {
        "/xsxy/xsxyqk_cxJxzxjhxfyqFKcxx.html?gnmkdm=N105515"
    };
    let data = s
        .session
        .query(
            path,
            HOME,
            &[
                ("fromXh_id", ""),
                ("xfyqjd_id", &group.id),
                ("xh_id", &s.owner),
            ],
        )
        .await?;
    data.as_array()
        .ok_or_else(Error::parse)?
        .iter()
        .map(|row| {
            let name = string(&row["KCMC"]);
            if name.is_empty() {
                return Err(Error::parse());
            }
            Ok(
                json!({"name":name,"code":string(&row["KCH"]),"type":string(&row["KCXZMC"]),
            "credits":string(&row["XF"]),"status":status(row),
            "term":format!("{} {}",string(&row["CJXNMC"]),string(&row["CJXQMC"])).trim()}),
            )
        })
        .collect()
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
    let mut entry = app.academics.plan.lock().await;
    let user = app.db.username()?;
    let scope = super::connection_scope(&app)?;
    if req.refresh
        || entry
            .as_ref()
            .is_none_or(|s| s.scope != scope || s.fetched.elapsed().as_secs() > 300)
    {
        let (session, owner) = session(&app).await?;
        let (groups, mut profile) = parse(&session.page(HOME).await?, &owner)?;
        if (profile["year"].is_null() || profile["major"].is_null())
            && let Ok(Some(code)) = app.db.get("timetable_current_term")
            && super::valid_term(&code)
            && let Ok(Ok(table)) = tokio::time::timeout(
                std::time::Duration::from_secs(5),
                super::timetable::query(&session, &code),
            )
            .await
        {
            complete_profile(&mut profile, &table["xsxx"], &owner);
        }
        require_same_account(&app.db.lock(), &owner)?;
        let fetched = Instant::now();
        if super::connection_scope(&app)? != scope {
            return Err(crate::transport::campus::changed());
        }
        *entry = Some(Arc::new(Snapshot {
            scope: scope.clone(),
            owner,
            session,
            groups,
            profile,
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
        let group = snapshot
            .groups
            .iter()
            .find(|g| g.leaf && g.id == id)
            .ok_or_else(|| Error::invalid("请刷新本人培养方案后选择课程分类"))?;
        let response = courses(&snapshot, group).await;
        if response.is_err() {
            let mut current = app.academics.plan.lock().await;
            if current.as_ref().is_some_and(|s| Arc::ptr_eq(s, &snapshot)) {
                current.take();
            }
        }
        json!({"group":id,"courses":response?,"checkedAt":now()})
    } else {
        json!({"groups":snapshot.groups,"profile":snapshot.profile,"checkedAt":snapshot.checked_at})
    };
    require_same_account(&app.db.lock(), &user)?;
    if scope != super::connection_scope(&app)? {
        return Err(crate::transport::campus::changed());
    }
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_use_a_matching_student_record_to_fill_gaps() {
        let mut p = json!({"year":null,"major":null});
        let r = json!({"XH":"student","NJMC":"2025级","ZYMC":"示例专业"});
        complete_profile(&mut p, &r, "other");
        assert!(p["year"].is_null() && p["major"].is_null());
        p["year"] = json!("2024");
        complete_profile(&mut p, &r, "student");
        assert!(p["major"].is_null());
        p["year"] = Value::Null;
        complete_profile(&mut p, &r, "student");
        assert_eq!(p, json!({"year":"2025","major":"示例专业"}));
    }
    #[test]
    fn official_credit_nodes_are_not_summed_or_duplicated() {
        let raw = r#"<input id="xh_id" value="student"><script>
            "<li id='liA' class='first start' fxfyqjd_id=''>" + "<div xfyqjd_id='A' jdkcsx='' leaf=''" +
            " sfmjd='0' ><p class='title1' id='pA' yxxf='12.5' yqzdxf='15' sftg='0'>主修&nbsp;"
            "<li id='liB' fxfyqjd_id='A'>" + "<div xfyqjd_id='B' jdkcsx='1' leaf='' sfmjd='1' ><p yxxf='10' yqzdxf='10' sftg='0'>" +
            "必修课程&nbsp;"
            "<li id='liB' fxfyqjd_id='A'>" + "<div xfyqjd_id='B' jdkcsx='1' leaf='' sfmjd='1' ><p yxxf='10' yqzdxf='10' sftg='0'>必修课程"
        </script>"#;
        let (g, _) = parse(raw, "student").unwrap();
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].earned, 12.5);
        assert_eq!(g[1].name, "必修课程");
        assert_eq!(g[1].parent, "A");
        assert!(!g[1].passed);
        assert!(parse(raw, "other").is_err());
        assert!(
            parse(
                &raw.replace("fxfyqjd_id='A'", "fxfyqjd_id='bad'"),
                "student"
            )
            .is_err()
        );
        assert_eq!(status(&json!({"XDZT":8})), "校外替代或认定");
        assert_eq!(status(&json!({"MAXCJ":"未开放","XDZT":"4"})), "在修");
    }
}
