use super::{
    super::{Session, session::verify_page, term},
    model::*,
};
use crate::{
    Error, Result, Value,
    transport::{number, selector, string, text},
};
use scraper::Html;
use std::{
    collections::{BTreeMap, HashSet},
    time::Duration,
};
use tokio::time::Instant;

pub(super) fn transient(err: &Error) -> bool {
    matches!(err.code, "JWGL_TIMEOUT" | "REMOTE_REQUEST_FAILED")
}

// One logical read owns both attempts. Never cancel a slow original just
// because its retry started, or let a fast transport failure win the race.
pub(super) async fn read_pair<T>(
    original: impl Future<Output = Result<T>>,
    retry: impl Future<Output = Result<T>>,
    delay: Duration,
) -> Result<T> {
    let due = tokio::time::sleep(delay);
    tokio::pin!(original, retry, due);
    tokio::select! {
        biased;
        result = &mut original => {
            if matches!(&result, Err(e) if transient(e)) {
                due.await;
                return retry.await;
            }
            return result;
        }
        _ = &mut due => (),
    }
    // Once both requests are in flight, a broken payload must not displace
    // a valid, slower one. A challenge or access denial always stops the read.
    let incomplete =
        |r: &Result<T>| matches!(r, Err(e) if transient(e) || e.code == "PARSER_CHANGED");
    tokio::select! {
        biased;
        result = &mut original => {
            if incomplete(&result) { retry.await } else { result }
        }
        result = &mut retry => {
            if incomplete(&result) { original.await } else { result }
        }
    }
}

async fn read_school<T>(
    s: &Session,
    path: &str,
    req: reqwest::RequestBuilder,
    decode: impl Fn(&str) -> Result<T>,
) -> Result<T> {
    let decode = &decode;
    let attempt = |builder: reqwest::RequestBuilder| async move {
        let response = s.send(builder.timeout(Duration::from_secs(45))).await?;
        let body = response.text().await?;
        if body.trim().is_empty() {
            return Err(Error::remote());
        }
        decode(&body)
    };
    // A category change is stateful, so only retry the read-only requests below.
    if matches!(path, INDEX | ROSTER | CATALOG | DETAIL) {
        let duplicate = req.try_clone().ok_or_else(Error::remote)?;
        read_pair(attempt(req), attempt(duplicate), super::READ_DELAY).await
    } else {
        attempt(req).await
    }
}

async fn index_page(s: &Session, owner: &str) -> Result<Option<Index>> {
    read_school(s, INDEX, s.http.get(s.base.join(INDEX)?), |html| {
        Index::parse(html, owner)
    })
    .await
}

const INDEX: &str = "/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512";
const DISPLAY: &str = "/xsxk/zzxkyzb_cxZzxkYzbDisplay.html?gnmkdm=N253512";
const CATALOG: &str = "/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html?gnmkdm=N253512";
const DETAIL: &str = "/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html?gnmkdm=N253512";
const ROSTER: &str = "/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html?gnmkdm=N253512";
use crate::transport::campus::SCHOOL as BASE;
use std::sync::Arc;

type Fields = BTreeMap<String, String>;
fn inputs(doc: &Html) -> Fields {
    doc.select(&selector("input[type=hidden][id]"))
        .filter_map(|el| {
            Some((
                el.attr("id")?.into(),
                el.attr("value").unwrap_or_default().trim().into(),
            ))
        })
        .collect()
}
fn val<'a>(f: &'a Fields, k: &str) -> &'a str {
    f.get(k).map_or("", String::as_str)
}
fn fields(f: &Fields, names: &str) -> Fields {
    names
        .split_whitespace()
        .map(|k| (k.to_owned(), val(f, k).to_owned()))
        .collect()
}
fn flag(f: &Fields, k: &str) -> Result<bool> {
    match val(f, k) {
        "1" => Ok(true),
        "0" => Ok(false),
        _ => Err(Error::parse()),
    }
}
fn blocked() -> Error {
    Error::new(
        409,
        "ENROLLMENT_REVIEW",
        "教务需要手动核对，请在自主选课页面查看提示。",
    )
}
fn inspect(html: &str) -> Result<()> {
    verify_page(html)?;
    if re!(r"访问过于频繁|请求过于频繁|请勿频繁").is_match(html) {
        return Err(Error::new(
            429,
            "ENROLLMENT_LIMIT",
            "教务提示操作频繁，已暂停请求，请稍后再试。",
        ));
    }
    if re!(r"请输入验证码|安全验证|请完成验证|非法访问|无权访问|无此权限|无操作权限").is_match(html)
    {
        return Err(blocked());
    }
    Ok(())
}

fn decode_query(path: &str, raw: &str) -> Result<Value> {
    if !raw.trim_start().starts_with(['[', '{']) {
        inspect(raw)?;
    }
    let data: Value = serde_json::from_str(raw).map_err(|e| {
        if e.is_eof() {
            Error::remote()
        } else {
            Error::parse()
        }
    })?;
    if let Some(message) = data.get("msg").and_then(Value::as_str) {
        inspect(message)?;
    }
    if data == 0 || data == "0" || string(&data["flag"]) == "0" {
        return Err(blocked());
    }
    let valid = match path {
        CATALOG => string(&data["flag"]) == "1" && data["tmpList"].is_array(),
        DETAIL | ROSTER => data.is_array(),
        _ => false,
    };
    if !valid {
        return Err(Error::parse());
    }
    Ok(data)
}

// Outside the selection window the portal may send a plain message.
// Ignore Javascript and styles, which often contain strings for every state.
fn closed(doc: &Html) -> bool {
    let text: String = doc
        .root_element()
        .descendants()
        .filter_map(|n| {
            let value = n.value().as_text()?;
            let parent = n.parent()?.value().as_element()?;
            (!matches!(parent.name(), "script" | "style" | "noscript")).then_some::<&str>(value)
        })
        .collect();
    re!(r"当前时间不可选课|不在选课时间|未到选课时间|选课尚未开始|选课.{0,6}(?:未开放|已关闭|未开始|已结束)|目前没有可选的轮次|该功能暂未开放")
        .is_match(&text)
}

pub struct Index {
    binding: Arc<()>,
    pub term: String,
    form: Fields,
    tabs: Vec<(Category, Fields)>,
}
// The school gateway wraps the category handler. Only extract the literal
// function body. The same strict queryCourse grammar applies to both pages.
fn category_action(raw: &str) -> &str {
    re!(r"(?x)^ \s*var\s+vpn_return\s*; \s*eval\(\s*vpn_rewrite_js\(
        \s*\(function\s*\(\)\s*\{ ([^{}]+) \}\)\.toString\(\)
        \.slice\(\s*\d+\s*,\s*-\d+\s*\)\s*,\s*\d+\s*\)\)\s*;
        \s*return\s+vpn_return\s*;?\s*$")
    .captures(raw)
    .and_then(|m| m.get(1))
    .map_or(raw, |body| body.as_str())
}
impl Index {
    #[cfg(feature = "test-support")]
    pub fn test_parse(html: &str, owner: &str) -> Result<Option<Self>> {
        Self::parse(html, owner)
    }
    fn parse(html: &str, owner: &str) -> Result<Option<Self>> {
        inspect(html)?;
        let doc = Html::parse_document(html);
        let mut f = inputs(&doc);
        if val(&f, "iskxk") == "0" || (!f.contains_key("iskxk") && closed(&doc)) {
            return Ok(None);
        }
        if !flag(&f, "iskxk")?
            || val(&f, "xh") != owner
            || owner.is_empty()
            || val(&f, "xxdm") != "10005"
        {
            return Err(Error::parse());
        }
        let term = term(val(&f, "xkxnm"), val(&f, "xkxqm"))?;
        f.insert("jg_id".into(), val(&f, "jg_id_1").to_owned());
        let mut tabs = vec![];
        for tab in doc.select(&selector("#nav_tab a[onclick]")) {
            let name = text(tab);
            let Some(cat) = [Category::Major, Category::Campus, Category::General]
                .into_iter()
                .find(|c| c.matches(&name))
            else {
                continue;
            };
            let parts = re!(r"^\s*queryCourse\(\s*this\s*,\s*'([\w-]+)'\s*,\s*'([\w-]+)'\s*,\s*'([\w-]+)'\s*,\s*'([\w-]+)'\s*,\s*'([\w-]*)'\s*\)\s*;?\s*$")
                .captures(category_action(tab.attr("onclick").unwrap_or_default()))
                .ok_or_else(Error::parse)?;
            if &parts[1] != cat.code() || tabs.iter().any(|(c, _)| *c == cat) {
                return Err(Error::parse());
            }
            let params = ["kklxdm", "xkkz_id", "njdm_id", "zyh_id", "xkkz_xh"]
                .into_iter()
                .enumerate()
                .map(|(n, k)| (k.into(), parts[n + 1].to_owned()))
                .collect();
            tabs.push((cat, params));
        }
        if tabs.is_empty() {
            return Err(Error::parse());
        }
        Ok(Some(Self {
            binding: Arc::new(()),
            term,
            form: f,
            tabs,
        }))
    }
    pub fn category(&self, preferred: Option<Category>) -> Option<Category> {
        preferred
            .filter(|cat| self.tabs.iter().any(|(c, _)| c == cat))
            .or_else(|| self.tabs.first().map(|(c, _)| *c))
    }
    fn tab(&self, category: Category) -> Option<Fields> {
        let tab = self.tabs.iter().find(|(c, _)| *c == category)?;
        let mut f = self.form.clone();
        f.extend(tab.1.clone());
        Some(f)
    }
}

pub struct Tab {
    binding: Arc<()>,
    pub term: String,
    category: Category,
    capped: bool,
    form: Fields,
    readable: bool,
}

impl Tab {
    pub fn readable(&self) -> bool {
        self.readable
    }
    pub fn category_order(&self) -> &str {
        val(&self.form, "kklxpx")
    }
    fn parse(category: Category, term: String, mut f: Fields, html: &str) -> Result<Option<Self>> {
        let doc = Html::parse_document(html);
        let page = inputs(&doc);
        if !page.contains_key("xklc") && closed(&doc) {
            return Ok(None);
        }
        for (k, v) in page {
            f.entry(k).or_insert(v);
        }
        if ["xklc", "xkly", "rwlx"]
            .iter()
            .any(|name| val(&f, name).is_empty())
        {
            return Err(Error::parse());
        }
        let in_time = flag(&f, "isinxksj")?;
        let capped = flag(&f, "rlkz")? | flag(&f, "cdrlkz")? | flag(&f, "rlzlkz")?;
        let readable = in_time || val(&f, "isInylsj") == "1" || val(&f, "xksjxskz") == "1";
        Ok(Some(Self {
            binding: Arc::new(()),
            term,
            category,
            capped,
            form: f,
            readable,
        }))
    }
    fn conditions(&self, filter: &Filter, detail: bool) -> Fields {
        let mut params = fields(
            &self.form,
            "rwlx xklc xkly bklx_id sfkkjyxdxnxq kzkcgs xqh_id jg_id gnjkxdnj
             zyh_id zyfx_id njdm_id bh_id xbm xslbdm mzm xz ccdm xsbj sfkknj sfkkzy kzybkxy
             sfznkx zdkxms sfkxq bhbcyxkjxb sfkcfx kkbk adzxk kxqxsbj kkbkdj bklbkcj
             xkkz_xh xkxnm xkxqm kklxdm bbhzxjxb zxgbxkkg xkkz_id rlkz glxxzgk sfkhk",
        );
        params.extend(fields(
            &self.form,
            if detail {
                "txbsfrl xkxskcgskg cdrlkz cxcykclxxskg rlzlkz jxbzcxskg"
            } else {
                "njdm_id_1 zyh_id_1 bjgkczxbbjwcx sfkgbcx sfrxtgkcxd tykczgxdcs xkzgbj"
            },
        ));
        if !detail {
            for (switch, field) in [("jxbzbkg", "jxbzb"), ("jxbzhkg", "zh")] {
                if val(&self.form, switch) == "1" {
                    params.insert(field.into(), val(&self.form, field).into());
                }
            }
        }
        if filter.day > 0 {
            params.insert("sksj_list[0]".into(), filter.day.to_string());
        }
        if !filter.keyword.is_empty() {
            params.insert("filter_list[0]".into(), filter.keyword.clone());
        }
        params
    }
    fn limit(&self, s: &Section, roster: &Roster) -> Result<Option<String>> {
        let xf = s.credits.parse::<f64>().map_err(|_| Error::parse())?;
        if !xf.is_finite() || xf < 0. {
            return Err(Error::parse());
        }
        for (category, count, credits) in [
            (None, "xkzgmc", "xkzgxf"),
            (Some(self.category_order()), "bxqzgxkmc", "bxqzgxkxf"),
        ] {
            let (n, total) = roster.totals(category);
            let max_count = val(&self.form, count)
                .parse::<i32>()
                .map_err(|_| Error::parse())?;
            let max_credits = val(&self.form, credits)
                .parse::<f64>()
                .map_err(|_| Error::parse())?;
            if max_count > 0 && n >= max_count as usize {
                return Ok(Some("已达到教务规定的门数上限".into()));
            }
            if max_credits > 0. && total + xf > max_credits + 1e-6 {
                return Ok(Some("将超过教务规定的学分上限".into()));
            }
        }
        Ok(None)
    }
}

impl Section {
    fn join(tab: &Tab, row: &Value, detail: &Value, roster: &Roster) -> Result<Option<Self>> {
        if tab.category == Category::Major {
            let nature = string(&detail["kcxzmc"]);
            if nature.is_empty() {
                return Err(Error::parse());
            }
            if !nature
                .split([',', '，', '、'])
                .any(|s| matches!(s.trim(), "专业选修课" | "专业选修"))
            {
                return Ok(None);
            }
        }
        let get = |row: &Value, k: &str| -> Result<String> {
            let s = string(&row[k]);
            if s.is_empty() {
                Err(Error::parse())
            } else {
                Ok(s)
            }
        };
        let code = get(row, "kch")?;
        let name = get(row, "kcmc")?;
        let class_name = get(row, "jxbmc")?;
        if !class_name.starts_with(&format!("({})-{code}-", tab.term)) {
            return Err(Error::parse());
        }
        let teacher = string(&detail["jsxx"])
            .split(';')
            .filter_map(|s| s.split('/').nth(1))
            .filter(|s| !s.is_empty() && *s != "--")
            .collect::<Vec<_>>()
            .join("、");
        let schedule = lines(&string(&detail["sksj"]));
        let restriction = if !meetings(&schedule).is_ok_and(|s| !s.is_empty()) {
            Some("上课时间待定或无法核对")
        } else {
            None
        };
        let mut section = Section {
            id: String::new(),
            category: tab.category,
            code,
            name,
            class_name,
            credits: get(row, "xf")?,
            teacher,
            schedule,
            room: lines(&string(&detail["jxdd"])),
            campus: string(&detail["xqumc"]),
            note: lines(&string(&detail["xkbz"])),
            count: number(&detail["yxzrs"])?,
            capacity: number(&detail["jxbrl"])?,
            capped: tab.capped,
            chosen: false,
            conflict: None,
            restriction: restriction.map(str::to_owned),
        };
        section.id = section.key()?;
        section.compare(roster);
        if !section.chosen && section.conflict.is_none() {
            section.conflict = tab.limit(&section, roster)?;
        }
        Ok(Some(section))
    }
}
pub struct Access {
    session: Session,
    binding: Arc<()>,
    last_tab: Option<(Category, Instant)>,
    last_request: Option<Instant>,
}
impl Session {
    pub fn enrollment(&self) -> Result<Access> {
        let trusted = self.base.as_str().trim_end_matches('/') == BASE;
        #[cfg(feature = "test-support")]
        let trusted = trusted || self.base.host_str() == Some("127.0.0.1");
        if !trusted {
            return Err(Error::invalid("自主选课仅支持北京工业大学本科教学管理系统"));
        }
        Ok(Access {
            session: self.clone(),
            binding: Arc::new(()),
            last_tab: None,
            last_request: None,
        })
    }
}

impl Access {
    pub fn owner(&self) -> &str {
        self.session.owner()
    }
    pub fn idle(&self) -> Duration {
        self.last_request.map(|v| v.elapsed()).unwrap_or_default()
    }
    pub async fn index(&mut self) -> Result<Option<Index>> {
        self.throttle().await;
        self.binding = Arc::new(());
        let mut index = index_page(&self.session, self.owner()).await?;
        if let Some(idx) = &mut index {
            idx.binding = self.binding.clone();
        }
        Ok(index)
    }
    fn check(&self, tab: &Tab) -> Result<()> {
        if !tab.readable || !Arc::ptr_eq(&tab.binding, &self.binding) {
            return Err(blocked());
        }
        Ok(())
    }
    async fn throttle(&mut self) {
        // Serialize requests, including the list of sections under each result page.
        if let Some(last) = self.last_request {
            tokio::time::sleep_until(last + Duration::from_millis(230)).await;
        }
        self.last_request = Some(Instant::now());
    }

    async fn post<T>(
        &mut self,
        path: &str,
        form: &Fields,
        decode: impl Fn(&str) -> Result<T>,
    ) -> Result<T> {
        self.throttle().await;
        let s = &self.session;
        let req = s
            .http
            .post(s.base.join(path)?)
            .form(form)
            .header("x-requested-with", "XMLHttpRequest")
            .header("referer", s.base.join(INDEX)?.as_str());
        read_school(s, path, req, decode).await
    }

    async fn query(&mut self, path: &str, form: &Fields) -> Result<Value> {
        self.post(path, form, |raw| decode_query(path, raw)).await
    }

    pub async fn tab(&mut self, index: &Index, category: Category) -> Result<Option<Tab>> {
        if !Arc::ptr_eq(&index.binding, &self.binding) {
            return Err(blocked());
        }
        let Some(f) = index.tab(category) else {
            return Ok(None);
        };
        if let Some((previous, at)) = self.last_tab
            && previous != category
        {
            tokio::time::sleep_until(at + super::READ_DELAY).await;
        }
        let mut params = fields(&f, "xkkz_id kklxdm xszxzt njdm_id zyh_id");
        params.insert("kspage".into(), "0".into());
        params.insert("jspage".into(), "0".into());
        self.last_tab = Some((category, Instant::now()));
        let html = self
            .post(DISPLAY, &params, |body| {
                inspect(body)?;
                Ok(body.to_owned())
            })
            .await?;
        let mut tab = Tab::parse(category, index.term.clone(), f, &html)?;
        if let Some(tab) = &mut tab {
            tab.binding = self.binding.clone();
        }
        Ok(tab)
    }

    pub async fn roster(&mut self, tab: &Tab) -> Result<Roster> {
        self.check(tab)?;
        let f = fields(
            &tab.form,
            "jg_id zyh_id njdm_id zyfx_id bh_id xz ccdm xqh_id xkxnm xkxqm xkly",
        );
        let data = self.query(ROSTER, &f).await?;
        Roster::parse(&data, &tab.term)
    }

    pub async fn list(
        &mut self,
        tab: &Tab,
        filter: &Filter,
        roster: &Roster,
        start: usize,
        report: impl Fn(usize, usize),
    ) -> Result<(Vec<Section>, Option<usize>)> {
        self.check(tab)?;
        if start == 0 || filter.category != tab.category || filter.clone().validate()? != *filter {
            return Err(Error::invalid("请检查选课查询条件"));
        }
        let mut f = tab.conditions(filter, false);
        // kcrow counts catalog entries, not teaching sections. One entry may
        // expand to many sections, or none after filtering required courses.
        const BATCH: usize = 16;
        let end = start.checked_add(BATCH - 1).ok_or_else(Error::parse)?;
        f.insert("kspage".into(), start.to_string());
        f.insert("jspage".into(), end.to_string());
        let data = self.query(CATALOG, &f).await?;
        let rows = data["tmpList"].as_array().ok_or_else(Error::parse)?;
        let next = rows
            .last()
            .map(|r| number(&r["kcrow"]))
            .transpose()?
            .filter(|n| *n >= end)
            .and_then(|n| n.checked_add(1));
        // Each distinct course expands into one detail request. Count a
        // course only after its response and all of its sections are valid.
        let total = rows
            .iter()
            .map(|r| string(&r["kch_id"]))
            .collect::<HashSet<_>>()
            .len();
        report(0, total);
        let mut seen = HashSet::new();
        let mut result = vec![];
        for row in rows {
            let id = string(&row["kch_id"]);
            if id.is_empty() {
                return Err(Error::parse());
            }
            if !seen.insert(id.clone()) {
                continue;
            }
            let mut f = tab.conditions(filter, true);
            f.insert("kch_id".into(), id.clone());
            for k in ["cxbj", "fxbj"] {
                f.insert(k.into(), string(&row[k]));
            }
            f.insert(
                "dzm".into(),
                urlencoding::encode(&string(&row["dzm"])).into_owned(),
            );
            let data = self.query(DETAIL, &f).await?;
            let details = data.as_array().ok_or_else(Error::parse)?;
            for item in rows.iter().filter(|it| it["kch_id"] == id) {
                let key = string(&item["jxb_id"]);
                if key.is_empty() {
                    return Err(Error::parse());
                }
                let mut matched = details.iter().filter(|d| d["jxb_id"] == key);
                let Some(detail) = matched.next() else {
                    return Err(Error::parse());
                };
                if matched.next().is_some() {
                    return Err(Error::parse());
                }
                if let Some(c) = Section::join(tab, item, detail, roster)? {
                    result.push(c);
                }
            }
            report(seen.len(), total);
        }
        Ok((result, next))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn a_late_original_read_survives_an_incomplete_retry() {
        for err in [Error::remote(), Error::parse()] {
            let (send, receive) = tokio::sync::oneshot::channel();
            let original = async {
                receive.await.unwrap();
                Ok("original")
            };
            let retry = async {
                send.send(()).unwrap();
                Err(err)
            };
            let result = read_pair(original, retry, Duration::from_millis(3)).await;
            assert_eq!(result.unwrap(), "original");
        }
    }

    #[tokio::test]
    async fn both_read_attempts_share_one_result_and_access_denial_stops_immediately() {
        let never = std::future::pending::<Result<i32>>();
        let shortly = Duration::from_millis(3);
        assert_eq!(read_pair(never, async { Ok(2) }, shortly).await.unwrap(), 2);
        let start = tokio::time::Instant::now();
        assert_eq!(
            read_pair(async { Err(Error::remote()) }, async { Ok(3) }, shortly)
                .await
                .unwrap(),
            3
        );
        assert!(start.elapsed() >= shortly);
        for code in [401, 403, 429] {
            let result = read_pair(
                async { crate::jwglxt::session::check_access(code) },
                async { panic!("replayed blocked request") },
                shortly,
            )
            .await;
            assert!(!transient(&result.unwrap_err()));
        }
        let result = read_pair(
            std::future::pending::<Result<()>>(),
            async { crate::jwglxt::session::check_access(429) },
            shortly,
        )
        .await;
        assert_eq!(result.unwrap_err().code, "JWGL_RATE_LIMITED");
    }
}
