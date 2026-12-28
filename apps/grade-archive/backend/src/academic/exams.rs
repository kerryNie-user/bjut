use super::{Session, session::millis, split, term};
use crate::{
    Error, Result, Value, db, json, now,
    transport::{attr, number, selector, string},
};
use rusqlite::{Connection, params};
use scraper::Html;
use std::collections::BTreeSet;

const INDEX: &str = "/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105";
pub(super) struct Exams {
    current: String,
    selected: String,
    terms: BTreeSet<String>,
    items: Vec<Value>,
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
fn parse_row(row: &Value, user: &str, selected: &str) -> Result<Value> {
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
    Ok(
        json!({"name":v("kcmc"),"time":time,"courseCode":v("kch"),"location":v("cdmc"),"campus":v("cdxqmc"),"seat":v("zwh")}),
    )
}
pub(super) async fn fetch(s: &Session, user: &str, requested: Option<&str>) -> Result<Exams> {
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
        let time = string(&row["time"]);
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
pub(super) fn save(db: &Connection, name: &str, mut data: Exams) -> Result<Value> {
    if data.items.is_empty()
        && let Some(min) = view(db, name, None)?["terms"]
            .as_array()
            .and_then(|a| a.last())
            .and_then(Value::as_str)
    {
        data.terms
            .retain(|c| c.as_str() >= min || c == &data.selected)
    }
    let terms = data.terms.into_iter().rev().collect::<Vec<_>>();
    let tx = db.unchecked_transaction()?;
    crate::changes::exams(&tx, name, &data.selected, &data.items)?;
    tx.execute("INSERT OR REPLACE INTO exam_snapshots(username,term_code,current_term,terms,checked_at,exams) VALUES(?,?,?,?,?,?)",
        params![name,data.selected,data.current,serde_json::to_string(&terms)?,now(),serde_json::to_string(&data.items)?])?;
    tx.commit()?;
    Ok(json!({"termCode":data.selected,"examCount":data.items.len()}))
}
pub(super) fn view(db: &Connection, name: &str, term: Option<&str>) -> Result<Value> {
    let rows = db::rows(
        db,
        "SELECT term_code,current_term,terms,checked_at,exams FROM exam_snapshots WHERE username=? ORDER BY id DESC",
        [name],
    )?;
    let current = rows.first().and_then(|r| r["current_term"].as_str());
    let selected = term.or(current);
    let mut terms: BTreeSet<String> = if let Some(r) = rows.first() {
        serde_json::from_str(&string(&r["terms"]))?
    } else {
        BTreeSet::new()
    };
    for r in &rows {
        terms.insert(string(&r["term_code"]));
    }
    let row = rows.iter().find(|r| r["term_code"].as_str() == selected);
    let exams: Value = if let Some(r) = row {
        serde_json::from_str(&string(&r["exams"]))?
    } else {
        json!([])
    };
    Ok(
        json!({"currentTerm":current,"termCode":selected,"terms":terms.into_iter().rev().collect::<Vec<_>>(),"checkedAt":row.map(|r|&r["checked_at"]),"exams":exams}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exams_cannot_cross_account_or_semester() {
        let (_dir, app) = crate::tests::fixture();
        let db = app.db.lock();
        let term = "2026-2027-2";
        let row = json!({"xh":"a","xnm":2026,"xqm":12,"kcmc":"示例","ksrq":"2027-06-01","kssj":"08:30","zwh":7});
        assert!(parse_row(&row, "b", term).is_err());
        assert!(parse_row(&row, "a", "2026-2027-1").is_err());
        let item = parse_row(&row, "a", term).unwrap();
        assert_eq!(item["time"], "2027-06-01 08:30");
        let record = Exams {
            current: term.into(),
            selected: term.into(),
            terms: BTreeSet::from([term.to_owned()]),
            items: vec![item],
        };
        save(&db, "a", record).unwrap();
        assert_eq!(view(&db, "b", None).unwrap()["exams"], json!([]));
        assert_eq!(view(&db, "a", None).unwrap()["exams"][0]["seat"], "7");
    }
}
