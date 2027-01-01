use super::{Session, session::millis, split, term};
use crate::{
    Error, Result, Value,
    transport::{attr, number, selector, string},
};
use scraper::Html;
use serde::Serialize;
use std::collections::BTreeSet;

const INDEX: &str = "/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105";
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Exam {
    pub name: String,
    pub time: String,
    pub course_code: String,
    pub location: String,
    pub campus: String,
    pub seat: String,
}

#[derive(Serialize, Debug)]
pub struct Exams {
    pub current: String,
    pub selected: String,
    pub terms: BTreeSet<String>,
    pub items: Vec<Exam>,
}
fn page(source: &str) -> Result<(String, BTreeSet<String>)> {
    let html = Html::parse_document(source);
    if attr(&html, "#isXs", "value") != Some("true") {
        return Err(Error::parse());
    }
    let current = term(
        attr(&html, "#cx_xnm option[selected]", "value").ok_or_else(Error::parse)?,
        attr(&html, "#cx_xqm option[selected]", "value").ok_or_else(Error::parse)?,
    )?;
    let mut terms = BTreeSet::new();
    for y in html
        .select(&selector("#cx_xnm option"))
        .filter_map(|e| e.attr("value"))
        .filter(|n| re!(r"^20[0-9]{2}$").is_match(n))
    {
        for sem in html
            .select(&selector("#cx_xqm option"))
            .filter_map(|e| e.attr("value"))
        {
            if let Ok(code) = term(y, sem)
                && code <= current
            {
                terms.insert(code);
            }
        }
    }
    Ok((current, terms))
}
pub fn parse_row(row: &Value, user: &str, selected: &str) -> Result<Exam> {
    super::validate_term(Some(selected))?;
    let (year, semester) = split(selected);
    let v = |key: &str| string(&row[key]);
    if v("xh") != user || v("xnm") != year || v("xqm") != semester || v("kcmc").is_empty() {
        return Err(Error::parse());
    }
    let date = v("ksrq");
    let mut time = v("kssj");
    if !date.is_empty() && !time.contains(&date) {
        time = format!("{date} {time}").trim_end().into()
    }
    Ok(Exam {
        name: v("kcmc"),
        time,
        course_code: v("kch"),
        location: v("cdmc"),
        campus: v("cdxqmc"),
        seat: v("zwh"),
    })
}
impl Session {
    pub async fn exams(&self, requested: Option<&str>) -> Result<Exams> {
        super::validate_term(requested)?;
        let s = self;
        let user = s.owner();
        let (current, mut terms) = page(&s.page(INDEX).await?)?;
        let selected = requested.unwrap_or(&current).to_string();
        terms.insert(selected.clone());
        let (y, sem) = split(&selected);
        let mut items = Vec::new();
        let mut total = None;
        for page in 1usize.. {
            let payload = s
                .query(
                    &format!("{INDEX}&doType=query"),
                    "",
                    &[
                        ("xnm", y),
                        ("xqm", sem),
                        ("ksmcdmb_id", ""),
                        ("kch", ""),
                        ("kc", ""),
                        ("ksrq", ""),
                        ("kkbm_id", ""),
                        ("_search", "false"),
                        ("nd", &millis()),
                        ("time", "0"),
                        ("queryModel.showCount", "100"),
                        ("queryModel.currentPage", &page.to_string()),
                        ("queryModel.sortName", ""),
                        ("queryModel.sortOrder", "asc"),
                    ],
                )
                .await?;
            let n = number(&payload["totalCount"])?;
            let pages = number(&payload["totalPage"])?;
            let rows = payload["items"].as_array().ok_or_else(Error::parse)?;
            if number(&payload["currentPage"])? != page
                || total.is_some_and(|v| v != (n, pages))
                || (n == 0 && (pages > 1 || !rows.is_empty()))
                || (n > 0 && (pages < page || pages > n || rows.is_empty()))
            {
                return Err(Error::parse());
            }
            total = Some((n, pages));
            if page == 1
                && let Some(row) = rows.first()
            {
                let admission = string(&row["njmc"]);
                if re!(r"^20[0-9]{2}$").is_match(&admission) && admission.as_str() <= y {
                    terms.retain(|c| c >= &admission)
                }
            }
            for row in rows {
                items.push(parse_row(row, user, &selected)?)
            }
            if page >= pages {
                if items.len() != n {
                    return Err(Error::parse());
                }
                break;
            }
        }
        items.sort_by_cached_key(|row| {
            let time = row.time.clone();
            if re!(r"^\d{4}-\d\d-\d\d").is_match(&time) {
                time
            } else {
                "\u{ffff}".into()
            }
        });
        Ok(Exams {
            current,
            selected,
            terms,
            items,
        })
    }
}
