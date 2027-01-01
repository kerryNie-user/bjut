use super::{Session, split, term, valid_term};
use crate::{
    Error, Result, Value, digest,
    transport::{attr, number, selector, string, text},
};
use scraper::Html;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};

fn unopened() -> Error {
    Error::new(
        409,
        "TIMETABLE_NOT_OPEN",
        "本次未获取到该学期课表，请稍后重试。",
    )
}
pub fn weeks(raw: &str) -> Result<Vec<usize>> {
    let normalized = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '周')
        .collect::<String>()
        .replace('（', "(")
        .replace('）', ")");
    let mut set = BTreeSet::new();
    for part in normalized.split([',', '，', '、', ';']) {
        let m = re!(r"^第?([0-9]+)(?:-([0-9]+))?(?:\(([单双])\))?$")
            .captures(part)
            .ok_or_else(Error::parse)?;
        let start = m[1].parse::<usize>().map_err(|_| Error::parse())?;
        let end = m
            .get(2)
            .map(|v| v.as_str().parse::<usize>())
            .transpose()
            .map_err(|_| Error::parse())?
            .unwrap_or(start);
        if start < 1 || end > 60 || start > end {
            return Err(Error::parse());
        }
        for w in start..=end {
            if m.get(3)
                .is_none_or(|v| (v.as_str() == "单") == !w.is_multiple_of(2))
            {
                set.insert(w);
            }
        }
    }
    if set.is_empty() {
        return Err(Error::parse());
    }
    Ok(set.into_iter().collect())
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lesson {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub key: String,
    pub name: String,
    pub course_code: String,
    pub teacher: String,
    pub location: String,
    pub campus_id: String,
    pub campus: String,
    pub day: Option<usize>,
    pub start_period: Option<usize>,
    pub end_period: Option<usize>,
    pub weeks: Vec<usize>,
    pub week_text: String,
    pub note: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub campus_id: String,
    pub period: usize,
    pub start_time: String,
    pub end_time: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub code: String,
    pub year: usize,
    pub semester: usize,
    pub start_date: Option<String>,
    pub max_week: usize,
}
#[derive(Debug, Serialize)]
pub struct Schedule {
    pub term: Calendar,
    pub lessons: Vec<Lesson>,
    pub periods: Vec<Period>,
}

pub fn lessons(v: &Value) -> Result<Vec<Lesson>> {
    if !v["kbList"].is_array()
        || v["jfckbkg"] != true
        || v["xnxqsfkz"] == "true"
        || !v["xkkg"].is_boolean()
    {
        return Err(Error::parse());
    }
    if v["xkkg"] == false {
        return Err(unopened());
    }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for key in ["kbList", "sjkList", "jxhjkcList"] {
        let Some(data) = v.get(key) else { continue };
        for row in data.as_array().ok_or_else(Error::parse)? {
            let field = |keys: &[&str]| {
                keys.iter()
                    .find_map(|k| row[k].as_str())
                    .unwrap_or("")
                    .to_string()
            };
            let week_text = field(&["zcd", "qsjsz"]);
            let weeks = if week_text.is_empty() {
                Vec::new()
            } else {
                weeks(&week_text)?
            };
            let scheduled = key == "kbList";
            let (day, first, last) = if scheduled {
                let day = number(&row["xqj"])?;
                let p = field(&["jcs"]);
                let m = re!(r"^(\d+)(?:-(\d+))?$")
                    .captures(&p)
                    .ok_or_else(Error::parse)?;
                let first = m[1].parse::<usize>().map_err(|_| Error::parse())?;
                let last = m
                    .get(2)
                    .map(|n| n.as_str().parse::<usize>())
                    .transpose()
                    .map_err(|_| Error::parse())?
                    .unwrap_or(first);
                if !(1..=7).contains(&day)
                    || first == 0
                    || last < first
                    || last > 30
                    || weeks.is_empty()
                {
                    return Err(Error::parse());
                }
                (Some(day), Some(first), Some(last))
            } else {
                (None, None, None)
            };
            let mut item = Lesson {
                key: String::new(),
                name: field(&["kcmc"]),
                course_code: field(&["kch"]),
                teacher: field(&["xm", "jsxm"]),
                location: field(&["cdmc"]),
                campus_id: field(&["xqh_id"]),
                campus: field(&["xqmc"]),
                day,
                start_period: first,
                end_period: last,
                weeks,
                week_text,
                note: if scheduled {
                    field(&["xkbz"])
                } else {
                    field(&["xkbz", "qtkcgs", "sjkcgs"])
                },
            };
            if item.name.is_empty() {
                return Err(Error::parse());
            }
            item.key = digest(serde_json::to_vec(&item)?);
            if seen.insert(item.key.clone()) {
                result.push(item)
            }
        }
    }
    Ok(result)
}
fn calendar(source: &str, today: &str) -> (Option<String>, HashMap<String, (String, usize)>) {
    let html = Html::parse_document(source);
    let mut dates = HashMap::new();
    let (mut current, mut prior) = (None, BTreeSet::new());
    for t in html.select(&selector("table")) {
        let Some(head) = t.select(&selector("thead")).next() else {
            continue;
        };
        let title = text(head).split_whitespace().collect::<String>();
        let Some(m) = re!(r"(20\d\d)-(20\d\d)学年([12])学期").captures(&title) else {
            continue;
        };
        let code = format!("{}-{}-{}", &m[1], &m[2], &m[3]);
        if !valid_term(&code) {
            continue;
        }
        let mut spans = re!(r"\d{4}-\d{2}-\d{2}").find_iter(&title);
        let start = spans.next().map(|m| m.as_str());
        let end = spans.next().map(|m| m.as_str());
        if start.is_none_or(|d| d <= today) {
            prior.insert(code.clone());
        }
        if start.is_some_and(|d| d <= today) && end.is_some_and(|d| d >= today) && current.is_none()
        {
            current = Some(code.clone())
        }
        let Some(line) = head.select(&selector("tr")).last() else {
            continue;
        };
        let weeks = line
            .select(&selector("th"))
            .map(|e| text(e).parse::<usize>().unwrap_or_default())
            .collect::<Vec<_>>();
        let Some(index) = weeks.iter().position(|w| *w == 1) else {
            continue;
        };
        let Some(row) = t.select(&selector("tbody tr")).next() else {
            continue;
        };
        let Some(date) = row
            .select(&selector("td"))
            .nth(index)
            .and_then(|e| e.attr("id"))
        else {
            continue;
        };
        let max = weeks.into_iter().max().unwrap_or(1);
        if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok() && max <= 60 {
            dates.insert(code, (date.into(), max));
        }
    }
    (current.or_else(|| prior.pop_last()), dates)
}
fn page_term(page: &str) -> Result<String> {
    let html = Html::parse_document(page);
    let year = attr(&html, "#xnm option[selected]", "value").ok_or_else(Error::parse)?;
    let semester = attr(&html, "#xqm option[selected]", "value").ok_or_else(Error::parse)?;
    term(year, semester)
}
const INDEX: &str = "/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151";
pub(super) async fn query(s: &Session, code: &str) -> Result<Value> {
    let (year, semester) = split(code);
    let v = s
        .query(
            "/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151",
            INDEX,
            &[
                ("xnm", year),
                ("xqm", semester),
                ("kzlx", "ck"),
                ("xsdm", ""),
                ("kclbdm", ""),
                ("kclxdm", ""),
            ],
        )
        .await?;
    if string(&v["xsxx"]["XNM"]) != year || string(&v["xsxx"]["XQM"]) != semester {
        return Err(Error::parse());
    }
    Ok(v)
}
async fn fetch(
    s: &Session,
    requested: Option<&str>,
    latest: Option<&str>,
) -> Result<Vec<Schedule>> {
    let html = s
        .page("/xtgl/index_cxAreaFive.html")
        .await
        .unwrap_or_default();
    let today = (chrono::Utc::now() + chrono::Duration::hours(8))
        .format("%F")
        .to_string();
    let (current, dates) = calendar(&html, &today);
    let mut codes = BTreeSet::new();
    if let Some(code) = requested {
        codes.insert(code.to_string());
    } else {
        codes.extend(current);
        codes.extend(latest.filter(|v| valid_term(v)).map(str::to_owned));
        match s.page(INDEX).await.and_then(|html| page_term(&html)) {
            Ok(c) => {
                codes.insert(c);
            }
            Err(err) if codes.is_empty() || err.status.as_u16() == 401 => return Err(err),
            _ => (),
        }
    }
    let first = codes.last().ok_or_else(Error::parse)?.to_owned();
    let mut initial = query(s, &first).await?;
    if requested.is_none()
        && let Ok(y) = number(&initial["xsxx"]["NJDM_ID"])
        && y >= 2000
    {
        let last = first[0..4].parse::<usize>().map_err(|_| Error::parse())?;
        for year in y..=last {
            for n in 1..=2 {
                let item = format!("{year}-{}-{n}", year + 1);
                if item < first {
                    codes.insert(item);
                }
            }
        }
    }
    let mut batch = Vec::new();
    for code in codes.into_iter().rev() {
        let v = if first == code {
            initial.take()
        } else {
            query(s, &code).await?
        };
        let lessons = match lessons(&v) {
            Err(e) if e.code == "TIMETABLE_NOT_OPEN" && requested.is_none() => continue,
            r => r?,
        };
        let (year, semester) = split(&code);
        let mut periods = Vec::new();
        let campus = lessons
            .iter()
            .filter(|l| l.day.is_some())
            .map(|l| l.campus_id.as_str())
            .collect::<BTreeSet<_>>();
        for id in campus {
            let data = s
                .query(
                    "/kbcx/xskbcx_cxRjc.html",
                    INDEX,
                    &[("xnm", year), ("xqm", semester), ("xqh_id", id)],
                )
                .await?;
            for p in data.as_array().ok_or_else(Error::parse)? {
                let period = number(&p["jcmc"])?;
                let start_time = string(&p["qssj"]);
                let end_time = string(&p["jssj"]);
                if !(1..=30).contains(&period)
                    || ![&start_time, &end_time]
                        .iter()
                        .all(|v| re!(r"^\d\d:\d\d$").is_match(v))
                {
                    return Err(Error::parse());
                }
                periods.push(Period {
                    campus_id: id.into(),
                    period,
                    start_time,
                    end_time,
                });
            }
        }
        let calendar = dates.get(&code);
        let max_week = lessons
            .iter()
            .flat_map(|l| &l.weeks)
            .copied()
            .max()
            .unwrap_or(1)
            .max(calendar.map_or(1, |v| v.1));
        batch.push(Schedule {
            term: Calendar {
                year: year.parse().map_err(|_| Error::parse())?,
                semester: if semester == "3" { 1 } else { 2 },
                code,
                start_date: calendar.map(|v| v.0.clone()),
                max_week,
            },
            lessons,
            periods,
        });
    }
    if batch.is_empty() {
        return Err(unopened());
    }
    Ok(batch)
}

impl Session {
    /// Query one semester or discover available semesters from the remote calendar.
    pub async fn timetable(&self, term: Option<&str>) -> Result<Vec<Schedule>> {
        self.timetable_with_hint(term, None).await
    }
    pub async fn timetable_with_hint(
        &self,
        term: Option<&str>,
        latest: Option<&str>,
    ) -> Result<Vec<Schedule>> {
        super::validate_term(term)?;
        fetch(self, term, latest).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weeks_support_parity_ranges_and_punctuation() {
        assert_eq!(
            weeks("第1-6周（单），4周、6-8周(双)").unwrap(),
            vec![1, 3, 4, 5, 6, 8]
        );
        for raw in ["1-0周", "0周", "9-3", "时间未定", "1-2-3"] {
            assert!(weeks(raw).is_err());
        }
    }
}
