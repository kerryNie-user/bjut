use crate::{Error, Result, Value, digest, transport::string};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    Major,
    Campus,
    General,
}

impl Category {
    pub fn code(self) -> &'static str {
        match self {
            Self::Major => "01",
            Self::Campus => "30",
            Self::General => "10",
        }
    }
    pub fn matches(self, name: &str) -> bool {
        match self {
            Self::Major => matches!(name, "主修课程" | "专业选修课"),
            Self::Campus => name == "校选专业课",
            Self::General => name == "通识选修课",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Filter {
    pub category: Category,
    pub keyword: String,
    pub day: u8,
}

impl Filter {
    pub fn validate(mut self) -> Result<Self> {
        self.keyword = self.keyword.trim().into();
        if self.day > 7
            || self.keyword.chars().count() > 80
            || self.keyword.chars().any(char::is_control)
        {
            return Err(Error::invalid("请检查选课查询条件"));
        }
        Ok(self)
    }
}
// The school returns one line per meeting, e.g. 星期五第1-2节{1-16周(单)}.
// A partially understood schedule must never be treated as free time.
#[derive(Debug, PartialEq, Clone, Serialize, Deserialize)]
pub struct Meeting {
    pub day: usize,
    pub first: usize,
    pub last: usize,
    pub weeks: Vec<usize>,
}

pub(super) fn lines(raw: &str) -> String {
    let normalized = re!(r"(?i)<br\s*/?>").replace_all(raw, "\n");
    normalized
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn meetings(raw: &str) -> Result<Vec<Meeting>> {
    let cleaned = lines(raw);
    if matches!(cleaned.as_str(), "" | "--" | "未排课") {
        return Ok(Vec::new());
    }
    cleaned
        .lines()
        .map(|line| {
            let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
            let m = re!(r"^(?:星期|周)([一二三四五六日天])第(\d+)(?:-(\d+))?节\{([^{}]+)\}$")
                .captures(&compact)
                .ok_or_else(Error::parse)?;
            let day = "一二三四五六日"
                .chars()
                .position(|v| m[1].starts_with(v))
                .unwrap_or(6)
                + 1;
            let first = m[2].parse().map_err(|_| Error::parse())?;
            let last = m
                .get(3)
                .map(|n| n.as_str().parse())
                .transpose()
                .map_err(|_| Error::parse())?
                .unwrap_or(first);
            if first == 0 || last < first || last > 30 {
                return Err(Error::parse());
            }
            Ok(Meeting {
                day,
                first,
                last,
                weeks: super::super::timetable::weeks(&m[4])?,
            })
        })
        .collect()
}

fn collide(a: &[Meeting], b: &[Meeting]) -> bool {
    a.iter().any(|x| {
        b.iter().any(|y| {
            x.day == y.day
                && x.first <= y.last
                && x.last >= y.first
                && x.weeks.iter().any(|w| y.weeks.contains(w))
        })
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub category: Category,
    pub code: String,
    pub name: String,
    pub class_name: String,
    pub credits: String,
    pub teacher: String,
    pub schedule: String,
    pub room: String,
    pub campus: String,
    pub note: String,
    pub count: usize,
    pub capacity: usize,
    pub capped: bool,
    pub chosen: bool,
    pub conflict: Option<String>,
    pub restriction: Option<String>,
}

impl Section {
    // Match sections across successive catalog pages without storing portal IDs.
    pub fn key(&self) -> Result<String> {
        Ok(digest(serde_json::to_vec(&(
            self.category,
            &self.code,
            &self.name,
            &self.class_name,
            &self.credits,
            &self.teacher,
            &self.schedule,
            &self.campus,
        ))?))
    }
    pub fn compare(&mut self, roster: &Roster) {
        self.chosen = roster.contains(self);
        self.conflict = if self.chosen {
            None
        } else {
            roster.conflict(self)
        };
    }
}

#[derive(Clone)]
pub struct Enrolled {
    pub name: String,
    pub code: String,
    pub class_name: String,
    pub meetings: Option<Vec<Meeting>>,
    pub category_order: String,
    pub credits: f64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timetable {
    pub checked_at: String,
    pub weeks: usize,
    pub periods: usize,
    pub courses: Vec<OccupiedCourse>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OccupiedCourse {
    pub name: String,
    pub meetings: Vec<Meeting>,
}

#[derive(Clone)]
pub struct Roster(pub Vec<Enrolled>);
impl Roster {
    pub fn timetable(&self, term_weeks: Option<usize>) -> Timetable {
        let mut weeks = term_weeks.filter(|n| (1..=60).contains(n)).unwrap_or(16);
        let mut periods = 12;
        let courses = self
            .0
            .iter()
            .map(|course| {
                let meetings = course.meetings.clone().unwrap_or_default();
                for slot in &meetings {
                    periods = periods.max(slot.last);
                    if let Some(&week) = slot.weeks.iter().max() {
                        weeks = weeks.max(week);
                    }
                }
                OccupiedCourse {
                    name: course.name.clone(),
                    meetings,
                }
            })
            .collect();
        Timetable {
            checked_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            weeks,
            periods,
            courses,
        }
    }
    pub fn parse(data: &Value, term: &str) -> Result<Self> {
        let mut chosen = Vec::new();
        for row in data.as_array().ok_or_else(Error::parse)? {
            let code = string(&row["kch"]);
            let name = string(&row["kcmc"]);
            let class_name = string(&row["jxbmc"]);
            let credits = string(&row["xf"])
                .parse::<f64>()
                .map_err(|_| Error::parse())?;
            if code.is_empty()
                || name.is_empty()
                || !class_name.starts_with(&format!("({term})-"))
                || !credits.is_finite()
                || credits < 0.
            {
                return Err(Error::parse());
            }
            chosen.push(Enrolled {
                code,
                name,
                class_name,
                meetings: row["sksj"].as_str().and_then(|s| meetings(s).ok()),
                category_order: string(&row["kklxpx"]),
                credits,
            });
        }
        Ok(Self(chosen))
    }
    pub fn contains(&self, s: &Section) -> bool {
        self.0
            .iter()
            .any(|r| r.code == s.code && r.class_name == s.class_name && r.name == s.name)
    }
    pub fn conflict(&self, s: &Section) -> Option<String> {
        if self.0.iter().any(|r| r.code == s.code) {
            return Some("同一课程已选其他教学班".into());
        }
        let slots = meetings(&s.schedule).ok()?;
        for other in &self.0 {
            let Some(ref existing) = other.meetings else {
                return Some(format!("无法核对《{}》的上课时间", other.name));
            };
            if collide(&slots, existing) {
                return Some(format!("与《{}》时间冲突", other.name));
            }
        }
        None
    }
    pub fn totals(&self, category: Option<&str>) -> (usize, f64) {
        let matching = self
            .0
            .iter()
            .filter(|r| category.is_none_or(|v| v == r.category_order));
        matching.fold((0, 0.), |(count, credits), r| {
            (count + 1, credits + r.credits)
        })
    }
    pub fn unscheduled(&self) -> usize {
        self.0
            .iter()
            .filter(|r| r.meetings.as_ref().is_none_or(Vec::is_empty))
            .count()
    }
}
