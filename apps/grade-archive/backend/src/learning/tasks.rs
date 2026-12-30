use super::{
    Course,
    session::{Page, field, trusted},
};
use crate::{
    App, Error, Result, Value, digest,
    error::Input,
    json,
    transport::{selector, text},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone, Utc};
use scraper::ElementRef;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use url::Url;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Kind {
    Work,
    Exam,
}
impl Kind {
    fn from(key: &str) -> Result<Self> {
        match key {
            "work" => Ok(Self::Work),
            "exam" => Ok(Self::Exam),
            _ => Err(Error::invalid("学习通列表类型无效")),
        }
    }
    fn source(self) -> &'static str {
        match self {
            Self::Work => "https://mooc1-api.chaoxing.com/work/stu-work",
            Self::Exam => "https://mooc1-api.chaoxing.com/exam-ans/exam/phone/examcode",
        }
    }
    fn path(self) -> &'static str {
        match self {
            Self::Work => "/mooc-ans/android/mtaskmsgspecial",
            Self::Exam => "/exam-ans/exam/phone/task-exam",
        }
    }
}
const LINK_LIFETIME: Duration = Duration::from_secs(3600);
type Destinations = HashMap<String, Url>;
pub(super) type Lists = HashMap<Kind, Listing>;

pub(super) struct Listing {
    at: Instant,
    rows: Value,
    urls: Destinations,
}

fn read(row: ElementRef<'_>, query: &str) -> String {
    row.select(&selector(query))
        .next()
        .map(text)
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn classify(status: &str) -> &'static str {
    match status {
        "已完成" | "待批阅" | "待批改" | "已批阅" | "已提交" | "已交" | "已批改" => {
            "submitted"
        }
        "未交" | "未提交" | "待提交" | "未完成" | "未开始" | "进行中" | "待做" | "待考试"
        | "待考" | "已发放" | "已打回" | "打回重做" => "pending",
        "已截止" | "已结束" | "已过期" | "已关闭" | "缺考" | "逾期未交" => {
            "closed"
        }
        _ => "unknown",
    }
}

// The list sometimes only gives a countdown. Keep that distinction for the UI.
fn time(raw: &str, now: DateTime<Utc>, kind: Kind) -> (Option<DateTime<Utc>>, bool) {
    let local = FixedOffset::east_opt(8 * 3600).unwrap();
    let absolute = re!(r"(\d{4})[-./年](\d{1,2})[-./月](\d{1,2})日?\s+(\d{1,2})[:：](\d{2})");
    let mut dates = absolute.captures_iter(raw).filter_map(|c| {
        let date =
            NaiveDate::from_ymd_opt(c[1].parse().ok()?, c[2].parse().ok()?, c[3].parse().ok()?)?;
        let dt = date.and_hms_opt(c[4].parse().ok()?, c[5].parse().ok()?, 0)?;
        local.from_local_datetime(&dt).single().map(|v| v.to_utc())
    });
    let first = dates.next();
    if kind == Kind::Exam {
        if raw.contains("截止") && !raw.contains("开始") && dates.next().is_none() {
            return (None, false);
        }
        return (first, false);
    }
    if let Some(date) = first {
        let last = dates.next();
        if raw.contains("开始") && !raw.contains("截止") && last.is_none() {
            return (None, false);
        }
        return (Some(last.unwrap_or(date)), false);
    }
    let raw = raw.split_whitespace().collect::<String>();
    if let Some(c) =
        re!(r"剩余(?:时间)?[:：]?(?:(\d+)天)?(?:(\d+)(?:小时|时))?(?:(\d+)分)?(?:(\d+)秒)?")
            .captures(&raw)
        && c.iter().skip(1).any(|x| x.is_some())
    {
        let part = |n: usize| {
            c.get(n)
                .map_or(Some(0), |v| v.as_str().parse::<u32>().ok())
                .map(i64::from)
        };
        let estimate = (|| {
            let seconds = part(1)? * 86400 + part(2)? * 3600 + part(3)? * 60 + part(4)?;
            let stamp = now.timestamp().checked_add(seconds)?;
            DateTime::from_timestamp(stamp - stamp.rem_euclid(60), 0)
        })();
        return (estimate, estimate.is_some());
    }
    (None, false)
}

fn parse(
    page: &Page,
    courses: &[Course],
    kind: Kind,
    now: DateTime<Utc>,
) -> Result<(Value, Destinations)> {
    let html = page.dom();
    let (container, title_sel, status_sel, clock_sel) = match kind {
        Kind::Work => ("#content ul.nav", "div[role=option] p", ".status", ".fr"),
        Kind::Exam => ("ul.ks_list", "dl.ks_text dt", ".ks_state", "dl.ks_text dd"),
    };
    let mut items = Vec::new();
    let mut seen = HashMap::new();
    let mut links = Destinations::new();
    let bad = || {
        Error::new(
            502,
            "LEARNING_TASKS",
            "学习通没有返回完整列表，请刷新或重新登录学习通",
        )
    };
    let rows = selector(&format!("{container} li"));
    for row in html.select(&rows) {
        let name = read(row, title_sel);
        if name.is_empty() && row.attr("data").is_none() {
            continue;
        }
        if name.is_empty() {
            return Err(bad());
        }
        let mut status = read(row, status_sel);
        if status.is_empty() && kind == Kind::Work {
            let label = read(row, "div[role=option] > span:first-of-type");
            if classify(&label) != "unknown" {
                status = label
            }
        }
        // The first exam detail can be a course name. Keep both boundaries when
        // the date range is split across separate elements, but never parse titles.
        let clock = row
            .select(&selector(clock_sel))
            .map(text)
            .collect::<Vec<_>>()
            .join(" ");
        let mut timing = time(&clock, now, kind);
        if timing.0.is_none() {
            for label in row
                .select(&selector("[aria-label]"))
                .filter_map(|e| e.attr("aria-label"))
            {
                let Some(m) = re!(r"剩余|截止|开始时间|考试时间").find(label) else {
                    continue;
                };
                timing = time(&label[m.start()..], now, kind);
                if timing.0.is_some() {
                    break;
                }
            }
        }
        let (at, estimated) = timing;
        let link = row
            .attr("data")
            .and_then(|v| trusted(&page.url, v).ok())
            .filter(|url| {
                url.host_str() == Some("mooc1-api.chaoxing.com")
                    && url.path() == kind.path()
                    && !field(url, "taskrefId").is_empty()
            });
        let param = |key: &str| link.as_ref().map(|url| field(url, key)).unwrap_or_default();
        let c = param("courseId");
        let k = param(if kind == Kind::Work {
            "clazzId"
        } else {
            "classId"
        });
        let course = courses
            .iter()
            .find(|course| course.course_id == c && course.class_id == k);
        let fallback = read(row, "div[role=option] span:nth-of-type(2):not(.fr)");
        let label = course.map(|x| x.name.as_str()).unwrap_or(&fallback);
        let identity = serde_json::to_vec(&(
            kind.path(),
            &c,
            &k,
            param("taskrefId"),
            param("msgId"),
            &name,
        ))?;
        let occurrence = seen.entry(identity).or_insert(0usize);
        *occurrence += 1;
        let id = digest(serde_json::to_vec(&(
            kind.path(),
            &c,
            &k,
            param("taskrefId"),
            param("msgId"),
            &name,
            *occurrence,
        ))?);
        let direct = link.is_some();
        if let Some(url) = link {
            links.insert(id.clone(), url);
        }
        items.push(json!({"id":id,"title":name,"course":label,"courseId":course.map(|c|&c.id),"direct":direct,
            "status":status,"state":classify(&status),"at":at.map(|d|d.to_rfc3339()),"estimated":estimated}));
    }
    if items.is_empty()
        && !re!(r"暂无(?:作业|考试|测验)|没有(?:作业|考试|测验)")
            .is_match(&text(html.root_element()))
    {
        return Err(bad());
    }
    Ok((json!({"items":items,"checkedAt":now.to_rfc3339()}), links))
}

pub(super) async fn list(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    if !super::strict(&body, &["kind", "cached"])
        || body.get("cached").is_some_and(|v| !v.is_boolean())
    {
        return Err(Error::invalid("学习通列表参数无效"));
    }
    let kind = Kind::from(body["kind"].as_str().unwrap_or_default())?;
    let (session, courses, owner) = {
        let inner = app.learning.inner.lock();
        if body["cached"] == true
            && let Some(list) = inner.task_lists.get(&kind)
            && list.at.elapsed() < LINK_LIFETIME
        {
            return Ok(Json(list.rows.clone()));
        }
        (
            inner
                .session
                .clone()
                .ok_or_else(|| Error::invalid("请先登录学习通"))?,
            inner.courses.clone(),
            inner.account.clone(),
        )
    };
    // Only request the aggregate list. No preview, countdown or exam endpoint is opened on refresh.
    let page = session.text(&Url::parse(kind.source())?, None).await?;
    if page.url.host_str() == Some("passport2.chaoxing.com")
        || page
            .dom()
            .select(&selector("form input[type=password]"))
            .next()
            .is_some()
    {
        return Err(Error::new(401, "LEARNING_EXPIRED", "学习通登录已失效"));
    }
    let now = Utc::now();
    let (mut value, links) = parse(&page, &courses, kind, now)?;
    if kind == Kind::Work {
        let today = now
            .with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap())
            .date_naive();
        value["currentCourseIds"] = json!(super::terms::current_courses(
            &courses,
            &app.db,
            &today.to_string()
        )?);
    }
    let mut inner = app.learning.inner.lock();
    if owner != inner.account {
        return Err(Error::conflict("学习通账号已变化"));
    }
    if kind == Kind::Exam
        && let Some(library) = inner.library.as_ref()
    {
        crate::reminders::cache_tasks(&app.db.lock(), &library.id, &value["items"])?;
    }
    let created = Instant::now();
    inner.task_lists.insert(
        kind,
        Listing {
            at: created,
            rows: value.clone(),
            urls: links,
        },
    );
    let weak = std::sync::Arc::downgrade(&app);
    tokio::spawn(async move {
        tokio::time::sleep(LINK_LIFETIME).await;
        if let Some(app) = weak.upgrade() {
            let mut inner = app.learning.inner.lock();
            if inner.task_lists.get(&kind).is_some_and(|v| v.at == created) {
                inner.task_lists.remove(&kind);
            }
        }
    });
    Ok(Json(value))
}

pub(super) async fn open(
    State(app): State<App>,
    Path((key, id)): Path<(String, String)>,
) -> Result<Response> {
    let kind = Kind::from(&key)?;
    if !super::valid_key(&id) {
        return Err(Error::invalid("任务入口无效"));
    }
    let inner = app.learning.inner.lock();
    let link = inner
        .task_lists
        .get(&kind)
        .filter(|v| v.at.elapsed() < LINK_LIFETIME)
        .and_then(|v| v.urls.get(&id))
        .map(|u| u.as_str())
        .unwrap_or(kind.source());
    Ok((
        StatusCode::FOUND,
        [
            (header::LOCATION, link),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
        ],
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn moment() -> DateTime<Utc> {
        "2026-12-27T14:10:31Z".parse().unwrap()
    }
    #[test]
    fn estimates_are_identified_and_missing_dates_are_unknown() {
        let (at, estimate) = time("剩余 26小时03分钟", moment(), Kind::Work);
        assert!(estimate);
        assert_eq!(at.unwrap().to_rfc3339(), "2026-12-28T16:13:00+00:00");
        assert_eq!(time("考试已完成", moment(), Kind::Exam), (None, false));
        assert_eq!(time("待定", moment(), Kind::Work), (None, false));
        let raw = "2026-12-29 13:30 - 2026-12-29 14:10";
        assert_eq!(
            time(raw, moment(), Kind::Exam).0.unwrap().to_rfc3339(),
            "2026-12-29T05:30:00+00:00"
        );
        assert_eq!(
            time(raw, moment(), Kind::Work).0.unwrap().to_rfc3339(),
            "2026-12-29T06:10:00+00:00"
        );
        assert_eq!(classify("未提交"), "pending");
        assert_eq!(classify(""), "unknown");
    }
    #[test]
    fn list_metadata_can_span_multiple_fields() {
        let page=Page{url:Url::parse(Kind::Exam.source()).unwrap(),html:r#"<ul class="ks_list">
         <li><dl class="ks_text"><dt>测验 A</dt><dd>课程 1</dd><dd>考试时间 2026-12-28 13:40</dd><dd>截止 2026-12-28 15:00</dd></dl></li>
         <li><dl class="ks_text"><dt>考试 2026-09-01 09:00</dt><dd>截止时间 2026-12-28 15:00</dd></dl></li>
        </ul>"#.into()};
        let (list, _) = parse(&page, &[], Kind::Exam, moment()).unwrap();
        assert_eq!(list["items"][0]["at"], "2026-12-28T05:40:00+00:00");
        assert!(list["items"][1]["at"].is_null());
        assert_eq!(list["items"][1]["state"], "unknown");
    }
    #[test]
    fn submitted_tasks_stay_visible_and_signed_links_stay_in_memory() {
        let mut page=Page{url:Url::parse(Kind::Work.source()).unwrap(),html:r#"<div id="content"><ul class="nav">
          <li data="/mooc-ans/android/mtaskmsgspecial?taskrefId=4&amp;enc_task=secret"><div role="option"><p>作业</p><span class="status">已完成</span><span>课程 1</span></div></li>
          <li data="https://other.com/"><div role="option"><p>作业</p><span class="status"></span></div></li></ul></div>"#.into()};
        let (list, links) = parse(&page, &[], Kind::Work, moment()).unwrap();
        assert!(!list.to_string().contains("secret"));
        assert_eq!(links.len(), 1);
        assert_eq!(list["items"][0]["state"], "submitted");
        assert_eq!(list["items"][1]["state"], "unknown");
        assert_ne!(list["items"][0]["id"], list["items"][1]["id"]);
        page.html = "<form>请登录</form>".into();
        assert!(parse(&page, &[], Kind::Work, moment()).is_err());
    }
}
