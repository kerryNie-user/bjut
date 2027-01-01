mod booking;
mod schedule;
use super::{Session, split, term};
use crate::{
    Error, Result, Value, json,
    transport::{attr, number, selector, string, text},
};
use chrono::{Datelike, Days, NaiveDate};
use futures_util::{StreamExt, TryStreamExt, stream};
use scraper::Html;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc};

const PAGE: &str = "/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155";
const QUERY: &str = "/cdjy/cdjy_cxKxcdlb.html?doType=query&gnmkdm=N2155";

pub use schedule::{Request as ScheduleQuery, Room as RoomId};

#[derive(Deserialize, Serialize, Debug)]
pub struct Choice {
    pub value: String,
    pub label: String,
}
#[derive(Deserialize, Serialize, Debug)]
pub struct Campus {
    pub value: String,
    pub label: String,
    pub buildings: Vec<Choice>,
    pub periods: Vec<String>,
}
#[derive(Deserialize, Serialize, Debug)]
pub struct Options {
    pub term: String,
    pub start: NaiveDate,
    pub end: NaiveDate,
    pub campuses: Vec<Campus>,
    pub campus: String,
    pub types: Vec<Choice>,
    #[serde(rename = "type")]
    pub kind: String,
}
#[derive(Deserialize, Serialize, Debug)]
pub struct RoomInfo {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub building: Option<String>,
    pub kind: String,
    pub seats: Option<usize>,
}
#[derive(Deserialize, Serialize, Debug)]
pub struct Rooms {
    pub rooms: Vec<RoomInfo>,
}

/// Results with all time blocks checked against both the free-room query
/// and the daily booking directory. Unknown entries have missing day records.
#[derive(Serialize, Debug)]
pub struct Availability {
    pub rooms: Vec<RoomInfo>,
    pub unknown: Vec<RoomInfo>,
}

struct Candidates {
    rooms: Vec<RoomInfo>,
    unknown: HashSet<String>,
}
impl Candidates {
    fn availability(self) -> Availability {
        let (unknown, rooms) = self
            .rooms
            .into_iter()
            .partition(|room| self.unknown.contains(&room.id));
        Availability { rooms, unknown }
    }
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(untagged)]
pub enum Schedule {
    Directory(Rooms),
    Week {
        date: NaiveDate,
        id: String,
        days: Vec<Option<u32>>,
        available: Vec<Option<u32>>,
    },
}

/// A single account and term. Query masks are local to this handle. The caller
/// decides how long to reuse it, and can discard it at any time.
pub struct Classrooms {
    session: Session,
    filters: Value,
    options: Options,
    schedule_slots: tokio::sync::Semaphore,
    cache: parking_lot::Mutex<booking::Cache>,
}
impl Classrooms {
    pub fn options(&self) -> &Options {
        &self.options
    }
    /// Return candidates in the upstream order, excluding confirmed conflicts.
    /// A missing daily entry does not rule out a candidate. For a strict
    /// separation use availability(), which needs no additional requests.
    pub async fn search(&self, query: &Search) -> Result<Rooms> {
        Ok(Rooms {
            rooms: query.run(self).await?.rooms,
        })
    }
    pub async fn availability(&self, query: &Search) -> Result<Availability> {
        Ok(query.run(self).await?.availability())
    }
    pub async fn schedule(&self, query: &ScheduleQuery) -> Result<Schedule> {
        Ok(serde_json::from_value(query.run(self).await?)?)
    }
}
impl Session {
    pub async fn classrooms(&self) -> Result<Classrooms> {
        let session = self.clone();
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

        Ok(Classrooms {
            session,
            options: serde_json::from_value(filters.clone())?,
            filters,
            schedule_slots: tokio::sync::Semaphore::new(2),
            cache: Default::default(),
        })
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

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Search {
    pub term: String,
    pub date: NaiveDate,
    pub end_date: Option<NaiveDate>,
    pub campus: String,
    pub building: String,
    pub kind: String,
    pub first: u32,
    pub last: u32,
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
    async fn run(&self, ctx: &Classrooms) -> Result<Candidates> {
        let mut unknown = HashSet::new();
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
                day.filter(&mut rooms, mask, &mut unknown);
                if rooms.is_empty() {
                    break;
                }
            }
        }
        let rooms = rooms
            .into_iter()
            .map(serde_json::from_value)
            .collect::<serde_json::Result<Vec<_>>>()?;
        Ok(Candidates { rooms, unknown })
    }
}

impl Classrooms {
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
    matches!(
        text,
        "" | "空" | "-" | "无" | "同步远程教学" | "由任课教师安排"
    ) || text.starts_with("具体上课安排须登录日新学堂")
        || re!(r"^测试[0-9]*$").is_match(text)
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
        for name in ["1教201（远程教学）", "（南区）实验楼", "测试技术实验室"]
        {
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
