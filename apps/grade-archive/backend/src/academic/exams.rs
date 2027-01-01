use crate::{Result, Value, db, json, now, string};
use bjut_sdk::jwglxt::exams::Exams;
use rusqlite::{Connection, params};
use std::collections::BTreeSet;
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
    let items = data
        .items
        .iter()
        .map(serde_json::to_value)
        .collect::<serde_json::Result<Vec<_>>>()?;
    crate::changes::exams(&tx, name, &data.selected, &items)?;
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
    use bjut_sdk::jwglxt::exams::parse_row;
    #[test]
    fn exams_cannot_cross_account_or_semester() {
        let (_dir, app) = crate::tests::fixture();
        let db = app.db.lock();
        let term = "2026-2027-2";
        let row = json!({"xh":"a","xnm":2026,"xqm":12,"kcmc":"示例","ksrq":"2027-06-01","kssj":"08:30","zwh":7});
        assert!(parse_row(&row, "b", term).is_err());
        assert!(parse_row(&row, "a", "2026-2027-1").is_err());
        let item = parse_row(&row, "a", term).unwrap();
        assert_eq!(item.time, "2027-06-01 08:30");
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
