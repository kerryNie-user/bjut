use super::{
    File as Item, content,
    session::{Form, Page, Session, field, input, set, trusted},
};
use crate::{
    Error, Result,
    html::{selector, text},
};
use std::collections::{HashSet, VecDeque};
use url::Url;

const ORIGIN: &str = "https://mooc2-ans.chaoxing.com";
use serde::Serialize;
use std::sync::Arc;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    pub(crate) url: Url,
    pub course_id: String,
    pub class_id: String,
    #[serde(skip)]
    pub(crate) cpi: String,
    #[serde(skip)]
    pub(crate) owner: Arc<()>,
}
#[derive(Default, Serialize)]
pub struct Materials {
    /// Real folder ids parallel to path on the materials page.
    /// Empty for synthetic folders used by chapters and homework.
    pub folder_ids: Vec<String>,
    pub path: Vec<String>,
    pub items: Vec<Item>,
    pub unavailable: Vec<String>,
}
impl Materials {
    pub fn folder(path: Vec<String>) -> Self {
        Self {
            path,
            ..Default::default()
        }
    }
}
fn discover(
    owner: &Arc<()>,
    page: &Page,
    found: &mut Vec<Course>,
    queue: &mut VecDeque<String>,
) -> Result<()> {
    let html = page.dom();
    for link in html.select(&selector("a[href*='stucoursemiddle']")) {
        let url = trusted(&page.url, link.attr("href").unwrap_or(""))?;
        let course_id = field(&url, "courseid");
        let class_id = field(&url, "clazzid");
        let cpi = field(&url, "cpi");
        let name = link
            .attr("title")
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| text(link));
        if name.is_empty()
            || [&course_id, &class_id, &cpi]
                .iter()
                .any(|number| !re!(r"^[0-9]+$").is_match(number))
        {
            continue;
        }
        let course = Course {
            id: format!("{course_id}-{class_id}"),
            owner: owner.clone(),
            name,
            course_id,
            class_id,
            cpi,
            url,
        };
        match found.iter_mut().find(|c| c.id == course.id) {
            Some(row) => *row = course,
            None => found.push(course),
        }
    }
    for folder in html.select(&selector("[id^='folder_']")) {
        if let Some(id) = folder
            .attr("id")
            .and_then(|s| s.strip_prefix("folder_"))
            .filter(|s| re!(r"^[0-9]+$").is_match(s))
        {
            queue.push_back(id.into());
        }
    }
    Ok(())
}
pub async fn courses(session: &Session) -> Result<Vec<Course>> {
    let base = Url::parse(ORIGIN)?;
    let landing = session.text(&base.join("visit/interaction")?, None).await?;
    let mut found = Vec::new();
    let mut queue = VecDeque::from(["0".to_string()]);
    discover(&session.owner, &landing, &mut found, &mut queue)?;
    let mut form: Form = {
        let doc = landing.dom();
        [
            ("courseType", "1"),
            ("courseFolderId", ""),
            ("query", ""),
            ("pageHeader", input(&doc, "#stuPageHeader")),
            ("single", input(&doc, "#single")),
            ("superstarClass", input(&doc, "#superstarClass")),
            ("isFirefly", input(&doc, "#isFirefly")),
            ("fid", input(&doc, "#filterFid")),
            ("from", input(&doc, "#from")),
        ]
        .into_iter()
        .map(|(k, v)| {
            (
                k.to_string(),
                if v.is_empty() && matches!(k, "pageHeader" | "isFirefly") {
                    "0"
                } else {
                    v
                }
                .to_string(),
            )
        })
        .collect()
    };
    let mut visited = HashSet::new();
    let list = base.join("mooc2-ans/visit/courselistdata")?;
    while let Some(folder) = queue.pop_front() {
        if !visited.insert(folder.clone()) {
            continue;
        }
        if visited.len() > 1000 {
            return Err(Error::invalid("课程目录过多，扫描已停止"));
        }
        form[1].1 = folder;
        let result = session.text(&list, Some(&form)).await?;
        if result.url.as_str().contains("passport2.chaoxing.com/login")
            || re!(r#"id=["'](?:phone|pwd)["']"#).is_match(&result.html)
        {
            return Err(Error::expired());
        }
        discover(&session.owner, &result, &mut found, &mut queue)?;
    }
    Ok(found)
}

fn material_url(page: &Page, course: &Course) -> Result<Url> {
    let doc = page.dom();
    for el in doc.select(&selector("[src],[href],[data-url]")) {
        if let Some(address) = ["src", "href", "data-url"]
            .into_iter()
            .filter_map(|k| el.attr(k))
            .find(|v| !v.is_empty())
            .filter(|v| v.contains("/coursedata/stu-datalist"))
        {
            return trusted(&page.url, address);
        }
    }
    let mut url = Url::parse(ORIGIN)?.join("mooc2-ans/coursedata/stu-datalist")?;
    let token = input(&doc, "#stuenc");
    let token = if token.is_empty() {
        field(&page.url, "enc")
    } else {
        token.to_string()
    };
    url.query_pairs_mut().extend_pairs([
        ("courseid", course.course_id.as_str()),
        ("clazzid", &course.class_id),
        ("cpi", &course.cpi),
        ("ut", "s"),
        ("t", &field(&page.url, "t")),
        ("stuenc", &token),
    ]);
    Ok(url)
}
struct Listing {
    page: Materials,
    folders: Vec<(String, String)>,
    params: Form,
}
fn parse_materials(result: &Page, course: &Course, path: Vec<String>) -> Result<Listing> {
    let doc = result.dom();
    if doc
        .select(&selector(".dataBody,#courseDataContent,.NoResult"))
        .next()
        .is_none()
    {
        return Err(Error::invalid(
            "资料页面未正常返回，可能登录已过期。请稍后重试",
        ));
    }
    let mut page = Materials {
        path,
        ..Default::default()
    };
    let mut folders = Vec::new();
    for row in doc.select(&selector(".dataBody_td[id][type]")) {
        let id = row.attr("id").unwrap_or("");
        let name = row
            .attr("dataname")
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| row.select(&selector(".rename_title")).map(text).collect());
        if !re!(r"^[0-9]+$").is_match(id) || name.is_empty() {
            continue;
        }
        if row.attr("type") == Some("afolder") {
            folders.push((id.to_owned(), name));
            continue;
        }
        let href = row
            .select(&selector(".operate_down a[href]"))
            .next()
            .and_then(|el| el.attr("href"))
            .unwrap_or("")
            .trim();
        if row.attr("isdown") == Some("0")
            || href.is_empty()
            || re!(r"(?i)^(#|javascript:)").is_match(href)
        {
            page.unavailable.push(name);
            continue;
        }
        let version = row.attr("objectid").filter(|s| !s.is_empty()).unwrap_or(id);
        page.items.push(Item::new(
            course,
            &page.path,
            id,
            name,
            version,
            Some(crate::session::attachment(&result.url, href)?),
        ));
    }
    let mut params = Vec::new();
    for el in doc.select(&selector("input[id],input[name]")) {
        let key = el.attr("id").or_else(|| el.attr("name")).unwrap_or("");
        if matches!(
            key,
            "courseid"
                | "classId"
                | "cpi"
                | "enc"
                | "t"
                | "ut"
                | "dataId"
                | "dataName"
                | "microTopicId"
                | "pageCount"
                | "totalPage"
                | "totalPages"
        ) {
            params.push((key.to_string(), el.attr("value").unwrap_or("").into()));
        }
    }
    Ok(Listing {
        page,
        folders,
        params,
    })
}
struct Entry {
    url: Url,
    ids: Vec<String>,
    path: Vec<String>,
    total: usize,
}
fn expand(
    mut entry: Entry,
    listing: Listing,
    seen: &mut HashSet<String>,
    queue: &mut VecDeque<Entry>,
) -> Result<Materials> {
    let invalid = || Error::invalid("资料分页信息异常");
    let raw = field(&entry.url, "pages");
    let current = if raw.is_empty() {
        1
    } else {
        raw.parse::<usize>().map_err(|_| invalid())?
    };
    let count = ["pageCount", "totalPage", "totalPages"]
        .iter()
        .find_map(|&key| {
            listing
                .params
                .iter()
                .rev()
                .find(|(k, v)| k == key && !v.is_empty())
                .map(|(_, v)| v)
        });
    let total = match count {
        Some(s) => s.parse().map_err(|_| invalid())?,
        None => entry.total,
    };
    if current < 1 || total > 10000 {
        return Err(invalid());
    }
    for (k, v) in &listing.params {
        if k.to_lowercase().contains("page")
            || (!entry.path.is_empty() && matches!(k.as_str(), "dataId" | "dataName"))
        {
            continue;
        }
        set(&mut entry.url, k, v)
    }
    for (id, name) in listing.folders {
        if !seen.insert(id.clone()) {
            continue;
        }
        let mut url = entry.url.clone();
        set(&mut url, "dataId", &id);
        set(&mut url, "dataName", &name);
        set(&mut url, "pages", "1");
        let mut path = entry.path.clone();
        if path.len() >= 128 {
            return Err(Error::changed("资料目录层级过多"));
        }
        path.push(name);
        let mut ids = entry.ids.clone();
        ids.push(id);
        queue.push_back(Entry {
            url,
            ids,
            path,
            total: 1,
        });
    }
    let mut page = listing.page;
    page.folder_ids = entry.ids.clone();
    if current < total {
        set(&mut entry.url, "pages", &(current + 1).to_string());
        queue.push_back(Entry { total, ..entry });
    }
    Ok(page)
}
async fn materials<S: ScanSink>(
    session: &Session,
    course: &Course,
    dir: &mut S,
) -> std::result::Result<(), S::Error> {
    let entry = session.text(&course.url, None).await?;
    let url = material_url(&entry, course)?;
    let mut seen = HashSet::from([field(&url, "dataId")]);
    let mut queue = VecDeque::from([Entry {
        url,
        ids: vec![],
        path: vec![],
        total: 1,
    }]);
    let mut pages = 0;
    while let Some(entry) = queue.pop_front() {
        pages += 1;
        if pages > 10000 {
            return Err(Error::changed("资料目录过多，扫描已停止").into());
        }
        let result = session.text(&entry.url, None).await?;
        let listing = parse_materials(&result, course, entry.path.clone())?;
        dir.add(expand(entry, listing, &mut seen, &mut queue)?)
            .await?;
    }
    Ok(())
}
/// One complete materials directory. Empty directories and files without
/// download permission are retained. The virtual root has no id or name.
#[derive(Default, Serialize)]
pub struct Folder {
    pub id: Option<String>,
    pub name: String,
    pub folders: Vec<Folder>,
    pub files: Vec<Item>,
    pub unavailable: Vec<String>,
}

struct MaterialTree(Folder);
impl ScanSink for MaterialTree {
    type Error = Error;

    async fn add(&mut self, page: Materials) -> Result<()> {
        if page.path.len() != page.folder_ids.len() || page.path.len() > 128 {
            return Err(Error::changed("资料目录信息不完整"));
        }
        let mut folder = &mut self.0;
        for (id, name) in page.folder_ids.into_iter().zip(page.path) {
            let index = folder
                .folders
                .iter()
                .position(|f| f.id.as_ref() == Some(&id))
                .unwrap_or_else(|| {
                    folder.folders.push(Folder {
                        id: Some(id),
                        name,
                        ..Default::default()
                    });
                    folder.folders.len() - 1
                });
            folder = &mut folder.folders[index];
        }
        folder.files.extend(page.items);
        folder.unavailable.extend(page.unavailable);
        Ok(())
    }

    fn reading(&mut self, _: String, _: Vec<String>, _: String) {}
}

/// A consumer may process each page immediately (with back pressure), or
/// collect the whole catalog with Session::catalog.
pub trait ScanSink: Send {
    type Error: From<Error>;
    fn add(
        &mut self,
        page: Materials,
    ) -> impl Future<Output = std::result::Result<(), Self::Error>> + Send;
    fn reading(&mut self, section: String, folders: Vec<String>, body: String);
}
#[derive(Serialize)]
pub struct Reading {
    pub section: String,
    pub folders: Vec<String>,
    #[serde(skip)]
    pub body: String,
}
#[derive(Default, Serialize)]
pub struct Catalog {
    pub pages: Vec<Materials>,
    pub readings: Vec<Reading>,
}
impl ScanSink for Catalog {
    type Error = Error;
    async fn add(&mut self, page: Materials) -> Result<()> {
        self.pages.push(page);
        Ok(())
    }
    fn reading(&mut self, section: String, folders: Vec<String>, body: String) {
        self.readings.push(Reading {
            section,
            folders,
            body,
        });
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentKind {
    Materials,
    Homework,
    Chapters,
}
impl Session {
    pub(crate) fn check(&self, course: &Course) -> Result<()> {
        if !Arc::ptr_eq(&self.owner, &course.owner) {
            return Err(Error::owner());
        }
        Ok(())
    }
    pub async fn courses(&self) -> Result<Vec<Course>> {
        courses(self).await
    }
    /// Assemble the complete tree from the same paginated scanner used by scan().
    /// For large courses use scan() to consume each page as it arrives.
    pub async fn materials(&self, course: &Course) -> Result<Folder> {
        let mut tree = MaterialTree(Folder::default());
        self.scan(course, ContentKind::Materials, &mut tree).await?;
        Ok(tree.0)
    }

    pub async fn catalog(&self, course: &Course, kind: ContentKind) -> Result<Catalog> {
        let mut catalog = Catalog::default();
        self.scan(course, kind, &mut catalog).await?;
        Ok(catalog)
    }

    pub async fn scan<S: ScanSink>(
        &self,
        course: &Course,
        kind: ContentKind,
        sink: &mut S,
    ) -> std::result::Result<(), S::Error> {
        self.check(course)?;
        match kind {
            ContentKind::Materials => materials(self, course, sink).await,
            ContentKind::Homework => content::homework(self, course, sink).await,
            ContentKind::Chapters => content::chapters(self, course, sink).await,
        }
    }
    pub async fn read_section(&self, course: &Course, id: &str) -> Result<String> {
        self.check(course)?;
        content::read_section(self, course, id).await
    }
}
#[cfg(feature = "test-support")]
impl Course {
    pub fn sample() -> Self {
        Self {
            id: "1-2".into(),
            course_id: "1".into(),
            class_id: "2".into(),
            cpi: "3".into(),
            name: "示例课".into(),
            url: Url::parse("https://mooc1.chaoxing.com/stu").unwrap(),
            owner: Arc::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{course, page};
    #[test]
    fn menu_with_javascript_href_needs_the_signed_course_fields() {
        let entry = page(
            r#"<a href="javascript:void(0)" data-url="/mooc2-ans/coursedata/stu-datalist">资料</a><input id=stuenc value=temporary>"#,
        );
        let url = material_url(&entry, &course()).unwrap();
        assert_eq!(field(&url, "stuenc"), "temporary");
        assert_eq!(field(&url, "courseid"), "1");
        assert_eq!(field(&url, "clazzid"), "2");
        let direct = page(r#"<iframe src="/coursedata/stu-datalist?dataId=45"></iframe>"#);
        assert_eq!(
            field(&material_url(&direct, &course()).unwrap(), "dataId"),
            "45"
        );
    }
    #[test]
    fn folder_paging_never_escapes_to_stale_parent_fields() {
        let result = page(
            r#"<div class="dataBody">
            <div class="dataBody_td" type="afolder" id="5" dataname="子文件夹"></div>
            <div class="dataBody_td" type="afolder" id="4" dataname="当前文件夹"></div>
            <div class="dataBody_td" type="file" id="10" dataname="课件" isdown="0"></div>
            <div class="dataBody_td" type="file" id="11" dataname="文件"><div class="operate_down"><a href="/download"></a></div></div>
            <input id=totalPages value=2><input id=dataId value=0><input id=dataName value=根目录></div>"#,
        );
        let path = vec!["当前文件夹".into()];
        let parsed = parse_materials(&result, &course(), path.clone()).unwrap();
        let entry = Entry {
            ids: vec!["4".into()],
            url: result.url.join("/list?dataId=4&pages=1").unwrap(),
            path,
            total: 1,
        };
        let mut seen = HashSet::from(["4".into()]);
        let mut queue = VecDeque::new();
        let batch = expand(entry, parsed, &mut seen, &mut queue).unwrap();
        assert_eq!(batch.unavailable, ["课件"]);
        assert_eq!(batch.items.len(), 1);
        assert_eq!(batch.items[0].folders, ["当前文件夹"]);
        assert_eq!(batch.folder_ids, ["4"]);
        assert_eq!(queue.len(), 2);
        assert_eq!(queue[0].ids, ["4", "5"]);
        assert_eq!(queue[1].ids, ["4"]);
        assert_eq!(field(&queue[0].url, "dataId"), "5");
        assert_eq!(field(&queue[1].url, "dataId"), "4");
        assert_eq!(field(&queue[1].url, "pages"), "2");
        assert!(parse_materials(&page("请登录"), &course(), Vec::new()).is_err());
    }
}
