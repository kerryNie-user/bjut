mod booking;
mod schedule;
use super::{Session, require_same_account, session, single, split, term};
use crate::{
    App, Error, Result, Value,
    error::Input,
    json,
    transport::{attr, number, selector, string, text},
};
use axum::{Json, extract::State};
use chrono::{Datelike, Days, NaiveDate};
use futures_util::{StreamExt, TryStreamExt, stream};
use scraper::Html;
use serde::Deserialize;
use std::{collections::HashSet, sync::Arc, time::Instant};

const PAGE: &str = "/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155";
const QUERY: &str = "/cdjy/cdjy_cxKxcdlb.html?doType=query&gnmkdm=N2155";

#[derive(Default)]
pub(super) struct Catalog {
    current: parking_lot::Mutex<Option<Arc<Context>>>,
    opening: tokio::sync::Mutex<()>,
}
struct Context {
    owner: String,
    scope: String,
    session: Session,
    loaded: Instant,
    filters: Value,
    schedule_slots: tokio::sync::Semaphore,
    cache: parking_lot::Mutex<booking::Cache>,
}
impl Catalog {
    pub fn clear(&self) {
        self.current.lock().take();
    }
    async fn open(&self, app: &App, force: bool) -> Result<Arc<Context>> {
        let _lock = self.opening.lock().await;
        let scope = super::session_scope(app)?;
        if !force
            && let Some(ctx) = self.current.lock().clone()
            && ctx.loaded.elapsed().as_secs() < 300
            && ctx.scope == scope
        {
            return Ok(ctx);
        }
        let (session, owner) = session(app).await?;
        let mut filters = parse_page(&session.page(PAGE).await?)?;
        let term_code = string(&filters["term"]);
        let (year, part) = split(&term_code);
        let default = string(&filters["campus"]);
        let fallback = filters
            .as_object_mut()
            .and_then(|v| v.remove("buildings"))
            .ok_or_else(Error::parse)?;
        // Only the initial campus has a building list in the page. Other campuses
        // can use different building IDs and different class times.
        for campus in filters["campuses"]
            .as_array_mut()
            .ok_or_else(Error::parse)?
        {
            let id = string(&campus["value"]);
            let req = session
                .http
                .get(session.base.join("/cdjy/cdjy_cxXqjc.html")?)
                .query(&[("xqh_id", id.as_str()), ("xnm", year), ("xqm", part)])
                .header("x-requested-with", "XMLHttpRequest")
                .header("referer", session.base.join(PAGE)?.as_str());
            match session.json(req).await.and_then(|v| campus_options(&v)) {
                Ok((buildings, periods)) => {
                    campus["buildings"] = buildings;
                    campus["periods"] = periods;
                }
                Err(e) if e.status == 401 || e.status == 429 => return Err(e),
                Err(_) => {
                    campus["buildings"] = if id == default {
                        fallback.clone()
                    } else {
                        json!([])
                    };
                    campus["periods"] = json!([]);
                }
            }
        }
        if super::session_scope(app)? != scope {
            return Err(Error::missing());
        }
        let ctx = Arc::new(Context {
            owner,
            scope,
            session,
            filters,
            loaded: Instant::now(),
            schedule_slots: tokio::sync::Semaphore::new(2),
            cache: Default::default(),
        });
        *self.current.lock() = Some(ctx.clone());
        Ok(ctx)
    }
}

fn campus_options(raw: &Value) -> Result<(Value, Value)> {
    let mut buildings = Vec::new();
    for row in raw["lhList"].as_array().ok_or_else(Error::parse)? {
        let id = string(&row["JXLDM"]);
        let label = string(&row["JXLMC"]);
        if !id.is_empty() && !label.is_empty() {
            buildings.push(json!({"value":id,"label":label}));
        }
    }
    let mut times = raw["jcList"].as_array().cloned().ok_or_else(Error::parse)?;
    times.sort_by_key(|v| number(&v["JCMC"]).unwrap_or(0));
    if !(1..=24).contains(&times.len()) {
        return Err(Error::parse());
    }
    let mut periods = Vec::new();
    for (index, row) in times.iter().enumerate() {
        let time = string(&row["SJD"]);
        if number(&row["JCMC"])? != index + 1
            || !re!(r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]-(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
                .is_match(&time)
        {
            return Err(Error::parse());
        }
        periods.push(time);
    }
    Ok((Value::Array(buildings), json!(periods)))
}

fn parse_page(raw: &str) -> Result<Value> {
    let doc = Html::parse_document(raw);
    let selected = |css| attr(&doc, css, "value").ok_or_else(Error::parse);
    let (year, part) = selected("#dm_cx option[selected]")?
        .split_once('-')
        .ok_or_else(Error::parse)?;
    let choices = |css| {
        doc.select(&selector(css))
            .filter_map(|el| {
                let value = el.attr("value")?.trim();
                let label = text(el);
                (!value.is_empty() && !label.is_empty() && el.attr("disabled").is_none())
                    .then(|| json!({"value":value,"label":label}))
            })
            .collect::<Vec<_>>()
    };
    let campuses = choices("#xqh_id option");
    let parse_date = |key: &str| {
        raw.split_once(key)
            .and_then(|(_, s)| s.get(..10))
            .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
            .ok_or_else(Error::parse)
    };
    let start = parse_date("ZXRQ=")?;
    let end = parse_date("ZDRQ=")?;
    // 教务的可查范围可能从第 0 周开始。周次掩码从第 1 周开始。
    let first_week = re!(r"\bZXZC=([01])\b")
        .captures(raw)
        .ok_or_else(Error::parse)?;
    let monday = start
        .checked_add_days(Days::new(if &first_week[1] == "0" { 7 } else { 0 }))
        .ok_or_else(Error::parse)?;
    if campuses.is_empty()
        || monday.weekday() != chrono::Weekday::Mon
        || !(0..(31 * 7)).contains(&(end - monday).num_days())
    {
        return Err(Error::parse());
    }
    Ok(
        json!({"term":term(year,part)?, "start":monday,"end":end, "campuses":campuses,
        "campus":selected("#xqh_id option[selected]").unwrap_or_default(),
        "buildings":choices("#lh option"),"types":choices("#cdlb_id option"),
        "type":selected("#cdlb_id option[selected]").unwrap_or_default()}),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Search {
    term: String,
    date: NaiveDate,
    end_date: Option<NaiveDate>,
    campus: String,
    building: String,
    kind: String,
    first: u32,
    last: u32,
}
fn invalid() -> Error {
    Error::invalid("请选择有效的校区、日期和节次")
}
fn date(filters: &Value, key: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(&string(&filters[key]), "%Y-%m-%d").map_err(|_| Error::parse())
}
fn site<'a>(filters: &'a Value, term: &str, campus: &str) -> Result<&'a Value> {
    if filters["term"] != term {
        return Err(invalid());
    }
    filters["campuses"]
        .as_array()
        .and_then(|list| list.iter().find(|c| c["value"] == campus))
        .ok_or_else(invalid)
}
fn period_count(campus: &Value) -> Result<u32> {
    let count = campus["periods"]
        .as_array()
        .filter(|v| !v.is_empty())
        .map_or(12, Vec::len);
    if count > 24 {
        return Err(Error::parse());
    }
    Ok(count as u32)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Block {
    weeks: u32,
    days: u8,
    periods: u32,
}

impl Block {
    // Empty time selectors return the room directory, never proof of availability.
    const DIRECTORY: Self = Self {
        weeks: 0,
        days: 0,
        periods: 0,
    };

    fn fields(&self) -> (String, String, String) {
        let days = (0..7)
            .filter(|i| self.days & (1 << i) != 0)
            .map(|i| (i + 1).to_string())
            .collect::<Vec<_>>()
            .join(",");
        (self.weeks.to_string(), days, self.periods.to_string())
    }
}

impl Search {
    fn dates(&self, count: u32) -> impl Iterator<Item = (NaiveDate, u32)> {
        let end = self.end_date.unwrap_or(self.date);
        self.date
            .iter_days()
            .take_while(move |d| *d <= end)
            .map(move |d| {
                let from = if d == self.date { self.first } else { 1 };
                let to = if d == end { self.last } else { count };
                (d, (1u32 << to) - (1u32 << (from - 1)))
            })
    }
    fn blocks(&self, filters: &Value) -> Result<Vec<Block>> {
        let campus = site(filters, &self.term, &self.campus)?;
        let count = period_count(campus)?;
        let allowed = |options: &Value, selected: &str| {
            selected.is_empty()
                || options
                    .as_array()
                    .is_some_and(|list| list.iter().any(|row| row["value"] == selected))
        };
        let start = date(filters, "start")?;
        let end = self.end_date.unwrap_or(self.date);
        if !allowed(&campus["buildings"], &self.building)
            || !allowed(&filters["types"], &self.kind)
            || self.date < start
            || end < self.date
            || end > date(filters, "end")?
            || (end - start).num_days() >= 217
            || !(1..=count).contains(&self.first)
            || !(1..=count).contains(&self.last)
            || self.date == end && self.last < self.first
        {
            return Err(invalid());
        }
        // School filters combine all selected weeks, weekdays and periods.
        // Group equal periods within a week, then merge only identical weekday sets.
        let mut parts: Vec<Block> = Vec::new();
        for (d, periods) in self.dates(count) {
            let weeks = 1u32 << ((d - start).num_days() / 7);
            let days = 1u8 << d.weekday().num_days_from_monday();
            if let Some(last) = parts
                .last_mut()
                .filter(|b| b.weeks == weeks && b.periods == periods)
            {
                last.days |= days;
            } else {
                parts.push(Block {
                    weeks,
                    days,
                    periods,
                });
            }
        }
        let mut blocks: Vec<Block> = Vec::new();
        for part in parts {
            if let Some(same) = blocks
                .iter_mut()
                .find(|b| b.days == part.days && b.periods == part.periods)
            {
                same.weeks |= part.weeks;
            } else {
                blocks.push(part);
            }
        }
        blocks.sort_by_key(|b| {
            std::cmp::Reverse(b.days.count_ones() * b.periods.count_ones() * b.weeks.count_ones())
        });
        Ok(blocks)
    }
    async fn run(&self, ctx: &Context) -> Result<Value> {
        let mut blocks = self.blocks(&ctx.filters)?.into_iter();
        let lookup = |block| ctx.free(block, &self.campus, &self.building, &self.kind, "");
        let mut rooms = lookup(blocks.next().ok_or_else(invalid)?).await?;
        for block in blocks {
            if rooms.is_empty() {
                break;
            }
            let next = lookup(block).await?;
            let ids: HashSet<_> = next.iter().map(|row| &row["id"]).collect();
            rooms.retain(|room| ids.contains(&room["id"]));
        }
        if !rooms.is_empty() {
            let count = period_count(site(&ctx.filters, &self.term, &self.campus)?)?;
            let mut daily = stream::iter(self.dates(count))
                .map(|(d, mask)| async move {
                    ctx.bookings(&self.campus, d, count, true)
                        .await
                        .map(|day| (day, mask))
                })
                .buffered(2);
            while let Some((day, mask)) = daily.try_next().await? {
                rooms.retain(|room| day.permits(room, mask));
                if rooms.is_empty() {
                    break;
                }
            }
        }
        Ok(json!({"rooms":rooms}))
    }
}

impl Context {
    async fn free(
        &self,
        block: Block,
        campus: &str,
        building: &str,
        kind: &str,
        name: &str,
    ) -> Result<Vec<Value>> {
        let (weeks, day, periods) = block.fields();
        let term = string(&self.filters["term"]);
        let (year, part) = split(&term);
        let mut seen = HashSet::new();
        let mut rooms = Vec::new();
        for page in 1..=20 {
            let data = self
                .session
                .query(
                    QUERY,
                    PAGE,
                    &[
                        ("xnm", year),
                        ("xqm", part),
                        ("xqh_id", campus),
                        ("lh", building),
                        ("cdlb_id", kind),
                        ("cdejlb_id", ""),
                        ("qszws", ""),
                        ("jszws", ""),
                        ("cdmc", name),
                        ("jyfs", "0"),
                        ("cdjylx", ""),
                        ("zcd", &weeks),
                        ("xqj", &day),
                        ("jcd", &periods),
                        ("queryModel.showCount", "300"),
                        ("queryModel.currentPage", &page.to_string()),
                        ("queryModel.sortName", "cdbh"),
                        ("queryModel.sortOrder", "asc"),
                        ("time", "1"),
                    ],
                )
                .await?;
            let total = number(&data["totalPage"])?;
            let rows = data["items"].as_array().ok_or_else(Error::parse)?;
            if total > 20 || (rows.is_empty() && number(&data["totalCount"])? != 0) {
                return Err(Error::parse());
            }
            for row in rows {
                let name = string(&row["cdmc"]);
                let id = room_id(row);
                if name.is_empty() || id.is_empty() {
                    return Err(Error::parse());
                }
                if placeholder(&name)
                    || (block != Block::DIRECTORY
                        && matches!(string(&row["sfybyy"]).as_str(), "是" | "1" | "已预约"))
                    || !seen.insert(id.clone())
                {
                    continue;
                }
                self.cache
                    .lock()
                    .locate(campus, &id, &name, &string(&row["lh"]));
                rooms.push(json!({"id":id,"name":name,"building":string(&row["jxlmc"]),"kind":string(&row["cdlbmc"]),"seats":number(&row["zws"]).ok()}));
            }
            if page >= total {
                break;
            }
        }
        Ok(rooms)
    }
}
fn room_id(row: &Value) -> String {
    let id = string(&row["cd_id"]);
    if id.is_empty() {
        string(&row["cdbh"])
    } else {
        id
    }
}
fn placeholder(name: &str) -> bool {
    // 教务把部分授课方式也列作场地。仅排除整条说明，保留带括号的真实教室名。
    let text = name.trim().trim_matches(['（', '）', '(', ')']).trim();
    matches!(text, "" | "空" | "-" | "无" | "同步远程教学" | "由任课教师安排")
        || text.starts_with("具体上课安排须登录日新学堂")
        || re!(r"^测试[0-9]*$").is_match(text)
}
pub(super) async fn refresh(app: &App) -> Result<()> {
    let ctx = app.academics.rooms.open(app, true).await?;
    if ctx.filters["campuses"]
        .as_array()
        .is_none_or(|list| list.iter().any(|c| c["periods"] == json!([])))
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
    Ok(Json(ctx.filters.clone()))
}
enum Query {
    Free(Search),
    Schedule(schedule::Request),
}
impl Query {
    async fn run(&self, ctx: &Context) -> Result<Value> {
        match self {
            Self::Free(q) => q.run(ctx).await,
            Self::Schedule(q) => q.run(ctx).await,
        }
    }
}
pub(super) async fn schedule(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let q = serde_json::from_value(body.clone()).map_err(|_| invalid())?;
    execute(app, body, Query::Schedule(q)).await
}
pub(super) async fn search(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let q: Search = serde_json::from_value(body.clone()).map_err(|_| invalid())?;
    execute(app, body, Query::Free(q)).await
}
async fn execute(app: App, body: Value, q: Query) -> Result<Json<Value>> {
    let key = format!(
        "classrooms:{}:{}",
        super::session_scope(&app)?,
        crate::digest(body.to_string())
    );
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
        if ctx.scope != super::session_scope(&s)? {
            return Err(Error::missing());
        }
        Ok(result)
    })
    .await
    .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn course_instructions_are_not_rooms() {
        for note in [
            "（具体上课安排须登录日新学堂，查看老师发布的通知）",
            "（同步远程教学）",
            "(由任课教师安排)",
            " （空） ",
        ] {
            assert!(placeholder(note));
        }
        for name in ["1教201（远程教学）", "（南区）实验楼", "测试技术实验室"] {
            assert!(!placeholder(name));
        }
    }
    #[test]
    fn ranges_cover_only_requested_slots_including_short_last_week() {
        let start = NaiveDate::from_ymd_opt(2026, 9, 7).unwrap();
        let end = start + Days::new(212);
        let filters = json!({"term":"2026-2027-1","start":start,"end":end,
            "campuses":[{"value":"1","buildings":[],"periods":["a","b","c","d"]}]});
        let mut q:Search=serde_json::from_value(json!({"term":"2026-2027-1","date":start,"campus":"1","kind":"","building":"","first":3,"last":2})).unwrap();
        for (first, last) in [
            (4, 7),
            (5, 6),
            (6, 7),
            (6, 14),
            (7, 19),
            (0, 212),
            (207, 212),
        ] {
            q.date = start + Days::new(first);
            q.end_date = Some(start + Days::new(last));
            let blocks = q.blocks(&filters).unwrap();
            assert!(blocks.len() <= 5);
            for day in 0..217 {
                for slot in 1..=4 {
                    let matches = blocks
                        .iter()
                        .filter(|b| {
                            b.weeks & (1 << (day / 7)) != 0
                                && b.days & (1 << (day % 7)) != 0
                                && b.periods & (1 << (slot - 1)) != 0
                        })
                        .count();
                    let expected = ((first, 3)..=(last, 2)).contains(&(day, slot));
                    assert_eq!(
                        matches,
                        usize::from(expected),
                        "{first}..{last}, day {day}, slot {slot}"
                    );
                }
            }
        }
        q.end_date = Some(start);
        assert!(q.blocks(&filters).is_err());
        q.end_date = Some(end + Days::new(1));
        assert!(q.blocks(&filters).is_err());
    }

    #[test]
    fn periods_and_buildings_belong_to_the_selected_campus() {
        let (buildings, periods) = campus_options(&json!({
            "lhList":[{"JXLDM":6,"JXLMC":"通1教"}],
            "jcList":[{"JCMC":2,"SJD":"09:20-10:05"},{"JCMC":1,"SJD":"08:30-09:15"}]
        }))
        .unwrap();
        assert_eq!(periods[0], "08:30-09:15");
        let filters = json!({"term":"2026-2027-1","start":"2026-09-07","end":"2027-01-12",
            "campuses":[{"value":"1","buildings":[{"value":"33"}]}, {"value":"2","buildings":buildings,"periods":periods}]});
        let mut q:Search=serde_json::from_value(json!({"term":"2026-2027-1","date":"2026-09-07","campus":"2","kind":"","building":"6","first":1,"last":2})).unwrap();
        assert!(q.blocks(&filters).is_ok());
        q.last = 3;
        assert!(q.blocks(&filters).is_err());
        q.last = 2;
        q.campus = "1".to_owned();
        assert!(q.blocks(&filters).is_err());
    }

    #[test]
    fn dates_follow_teaching_weeks_not_the_system_calendar() {
        let filters = parse_page(
            r#"<select id=dm_cx><option selected value="2026-3">秋</option></select>
        <select id=xqh_id><option value="1" selected>本部</option></select>
        <script>let range = 'ZXRQ=2026-08-31, ZXZC=0, ZDRQ=2027-01-12';</script>"#,
        )
        .unwrap();
        let mut q:Search=serde_json::from_value(json!({"term":"2026-2027-1","date":"2026-09-07","campus":"1","kind":"","building":"","first":1,"last":2})).unwrap();
        assert_eq!(
            q.blocks(&filters).unwrap()[0].fields(),
            ("1".into(), "1".into(), "3".into())
        );
        q.date = "2026-12-30".parse().unwrap();
        q.first = 3;
        q.last = 5;
        assert_eq!(
            q.blocks(&filters).unwrap()[0].fields(),
            ("65536".into(), "3".into(), "28".into())
        );
        q.last = 2;
        assert!(q.blocks(&filters).is_err());
        q.last = 12;
        q.date = "2027-01-13".parse().unwrap();
        assert!(q.blocks(&filters).is_err());
        q.date = "2026-09-06".parse().unwrap();
        assert!(q.blocks(&filters).is_err());
        q.date = "2026-09-07".parse().unwrap();
        q.campus = "foreign".into();
        assert!(q.blocks(&filters).is_err());
    }
}
