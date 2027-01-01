//! Authenticated academic queries. No stored grades or local inclusion rules.
pub mod enrollment;
mod records;
mod session;
use crate::{BjutClient, Credentials, Error, Result};
pub use records::{Grade, Metric, Ranking, Rankings, valid_rank};
pub use session::Session as JwglxtSession;
use session::Session;

pub struct Jwglxt<'a>(pub(crate) &'a BjutClient);
impl Jwglxt<'_> {
    pub async fn login(&self, credentials: Credentials<'_>) -> Result<JwglxtSession> {
        Session::login(self.0, credentials).await
    }
}

pub fn valid_term(s: &str) -> bool {
    re!(r"^[0-9]{4}-[0-9]{4}-[12]$").is_match(s)
        && s[..4].parse::<u32>().unwrap_or_default() + 1
            == s[5..9].parse::<u32>().unwrap_or_default()
}
fn term(year: &str, semester: &str) -> Result<String> {
    let y = year.parse::<u32>().map_err(|_| Error::parse())?;
    if !(1000..=9998).contains(&y) {
        return Err(Error::parse());
    }
    let n = match semester {
        "3" => 1,
        "12" => 2,
        _ => return Err(Error::parse()),
    };
    Ok(format!("{y}-{}-{n}", y + 1))
}
fn split(code: &str) -> (&str, &str) {
    (&code[..4], if code.ends_with("-1") { "3" } else { "12" })
}

pub mod classrooms;
pub mod exams;
pub mod plan;
pub mod timetable;

fn validate_term(code: Option<&str>) -> Result<()> {
    if code.is_some_and(|code| !valid_term(code)) {
        return Err(Error::invalid("查询学期无效"));
    }
    Ok(())
}
