use super::{
    File as Item, ScanSink,
    scan::{Course, Materials},
    session::{Page, Session, attachment, field, input, set, trusted},
};
use crate::{
    Error, Result, Value, digest,
    html::{attr, selector, string, text},
};
use scraper::{ElementRef, Html};
use std::collections::{HashMap, HashSet};
use url::Url;

fn clean(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn matches(el: ElementRef, query: &str) -> bool {
    selector(query).matches(&el)
}

fn entry(page: &Page, c: &Course, chapter: bool) -> Result<Option<(Url, Url)>> {
    let doc = page.dom();
    let query = if chapter {
        "a[data-url*='/mycourse/studentcourse']"
    } else {
        "a[data-url*='/work/list'],iframe[src*='/work/list']"
    };
    let Some(link) = doc
        .select(&selector(query))
        .next()
        .and_then(|el| el.attr("data-url").or_else(|| el.attr("src")))
    else {
        if input(&doc, "#courseid") == c.course_id && input(&doc, "#clazzid") == c.class_id {
            return Ok(None);
        }
        return Err(Error::invalid(if chapter {
            "无法读取章节入口"
        } else {
            "无法读取课程作业入口"
        }));
    };
    let mut url = trusted(&page.url, link)?;
    let mut fields = vec![
        ("cpi", c.cpi.as_str()),
        ("ut", "s"),
        ("t", input(&doc, "#t")),
        ("stuenc", input(&doc, "#enc")),
    ];
    if chapter {
        fields.extend([
            ("courseid", c.course_id.as_str()),
            ("clazzid", &c.class_id),
            ("userId", input(&doc, "#userId")),
            ("enc2", input(&doc, "#enc2")),
        ]);
    } else {
        fields.extend([
            ("courseId", c.course_id.as_str()),
            ("classId", &c.class_id),
            ("enc", input(&doc, "#workEnc")),
        ]);
    }
    for (name, value) in fields {
        if !value.is_empty() && !url.query_pairs().any(|(k, _)| k == name) {
            url.query_pairs_mut().append_pair(name, value);
        }
    }
    let host = input(&doc, "#moocDomainName");
    let host = if !chapter || host.is_empty() {
        Url::parse("https://mooc1.chaoxing.com")?
    } else {
        trusted(&page.url, host)?
    };
    Ok(Some((url, host)))
}

struct Work {
    id: String,
    name: String,
    url: Option<Url>,
}
fn homework_list(page: &Page) -> Result<(Vec<Work>, Option<Url>)> {
    let doc = page.dom();
    if doc
        .select(&selector(".bottomList,.NoResult"))
        .next()
        .is_none()
        && !re!(r"暂无作业|没有作业").is_match(&text(doc.root_element()))
    {
        return Err(Error::invalid("作业列表未正常返回"));
    }
    let mut works = vec![];
    let mut counts: HashMap<String, usize> = HashMap::new();
    for (i, row) in doc
        .select(&selector(
            ".bottomList li[data],.bottomList li[onclick*='goTask']",
        ))
        .enumerate()
    {
        let name = row
            .select(&selector(".right-content p,.overHidden2"))
            .next()
            .map(text)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("作业{}", i + 1));
        let mut url = row
            .attr("data")
            .filter(|s| !s.is_empty())
            .map(|s| trusted(&page.url, s))
            .transpose()?;
        let id = url.as_ref().map(|u| field(u, "workId")).unwrap_or_default();
        // Never activate a timed, locked or submission-only task.
        if id.is_empty()
            || row.attr("aria-disabled") == Some("true")
            || re!(r"限时|计时|未开始|未开放|待发布|已锁定").is_match(&text(row))
            || url
                .as_ref()
                .is_none_or(|u| !re!(r"/work/(task|view)$").is_match(u.path()))
        {
            url = None;
        }
        *counts.entry(name.clone()).or_default() += 1;
        works.push(Work {
            id: if id.is_empty() { i.to_string() } else { id },
            name,
            url,
        });
    }
    for work in &mut works {
        if counts[&work.name] > 1 {
            work.name.push_str(&format!("（{}）", work.id))
        }
    }
    let next = doc
        .select(&selector("a:not(.disabled)"))
        .find(|el| matches(*el, "[rel=next],.next") || text(*el).contains("下一页"))
        .and_then(|el| el.attr("href"))
        .filter(|s| !s.is_empty() && !re!(r"(?i)^(#|javascript:)").is_match(s))
        .map(|raw| trusted(&page.url, raw))
        .transpose()?;
    Ok((works, next))
}

/// A published section, locked entry or grouping heading on the chapter index.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Section {
    pub path: Vec<String>,
    /// Only published entries belonging to this class have a readable id.
    pub id: Option<String>,
    pub locked: bool,
}
fn sections(page: &Page, c: &Course) -> Result<Vec<Section>> {
    let doc = page.dom();
    let mut parents: HashMap<String, Vec<String>> = HashMap::new();
    let mut seen = HashSet::new();
    let mut result = vec![];
    for row in doc.select(&selector(".chapter_item")) {
        let index = row
            .select(&selector(".catalog_sbar,.catalog_num"))
            .next()
            .map(|e| clean(&text(e)))
            .unwrap_or_default()
            .trim_end_matches('.')
            .to_owned();
        let title = row
            .attr("title")
            .filter(|t| !t.is_empty())
            .map(clean)
            .unwrap_or_else(|| {
                row.select(&selector(".clicktitle"))
                    .flat_map(|e| e.descendants())
                    .filter_map(|n| {
                        if n.ancestors()
                            .filter_map(ElementRef::wrap)
                            .any(|el| el.value().classes().any(|cl| cl == "catalog_sbar"))
                        {
                            return None;
                        }
                        n.value().as_text().map(|t| t.to_string())
                    })
                    .collect::<String>()
            });
        let label = clean(&format!("{index} {title}"));
        let mut path = index
            .rsplit_once('.')
            .and_then(|(prefix, _)| parents.get(prefix))
            .cloned()
            .unwrap_or_else(|| vec!["章节".into()]);
        path.push(if label.is_empty() {
            format!("第{}节", result.len() + 1)
        } else {
            label
        });
        if !index.is_empty() {
            parents.insert(index, path.clone());
        }
        let click = row.attr("onclick").unwrap_or("");
        let link=re!(r#"^\s*toOld\(\s*['"]?([0-9]+)['"]?\s*,\s*['"]?([0-9]+)['"]?\s*,\s*['"]?([0-9]+)['"]?\s*,\s*['"]?([0-9]+)"#).captures(click);
        if let Some(m) = &link
            && !seen.insert(m[2].to_string())
        {
            continue;
        }
        let locked = matches(row, ".locked,[aria-disabled=true]")
            || row
                .select(&selector(".catalog_task,.catalog_state"))
                .any(|el| re!(r"未开放|未解锁|禁止访问|未到开放时间").is_match(&text(el)));
        let id = link
            .filter(|m| !locked && m[1] == c.course_id && m[3] == c.class_id && &m[4] == "0")
            .map(|m| m[2].to_string());
        let locked = id.is_none() && (locked || !click.is_empty() || row.attr("id").is_some());
        result.push(Section { path, id, locked });
    }
    if result.is_empty() && !re!(r"暂无章节|没有章节").is_match(&text(doc.root_element())) {
        return Err(Error::invalid("章节目录未正常返回"));
    }
    Ok(result)
}

fn card_links(page: &Page, id: &str) -> Result<Option<Vec<(Url, String)>>> {
    let doc = page.dom();
    let labels: Vec<_> = doc
        .select(&selector(".prev_ul li"))
        .map(|el| clean(el.attr("title").unwrap_or("")))
        .collect();
    let invalid = || Error::invalid("章节分页信息异常");
    let count = match attr(&doc, "#cardcount", "value") {
        Some(raw) => raw.parse::<usize>().map_err(|_| invalid())?,
        None => labels.len(),
    };
    let Some(src) = attr(&doc, "#iframe", "src").filter(|s| !s.is_empty()) else {
        let body = text(doc.root_element());
        if re!(r"未开放|未解锁|无权访问|暂不可见|请先完成").is_match(&body) {
            return Ok(None);
        }
        if count == 0 && re!(r"暂无内容|暂无章节").is_match(&body) {
            return Ok(Some(Vec::new()));
        }
        return Err(Error::invalid("章节内容未正常返回"));
    };
    let mut url = trusted(&page.url, src)?;
    if count > 500 || !url.path().ends_with("/knowledge/cards") || field(&url, "knowledgeid") != id
    {
        return Err(invalid());
    }
    Ok(Some(
        (0..count)
            .map(|n| {
                set(&mut url, "num", &n.to_string());
                (url.clone(), labels.get(n).cloned().unwrap_or_default())
            })
            .collect(),
    ))
}

enum Source {
    Direct(Url),
    Preview(String),
    Unavailable,
}
struct Attachment {
    name: String,
    key: String,
    version: String,
    source: Source,
}
struct Content {
    chapter: bool,
    blocked: bool,
    images: usize,
    seen: HashSet<String>,
    attachments: Vec<Attachment>,
    body: String,
}
fn disabled(v: &str) -> bool {
    matches!(v, "false" | "0")
}
impl Content {
    fn new(doc: &Html, chapter: bool) -> Self {
        Self {
            chapter,
            blocked: disabled(input(doc, "#allowDownloadAttachment")),
            images: 0,
            seen: HashSet::new(),
            attachments: Vec::new(),
            body: String::new(),
        }
    }
    fn attachment(&mut self, el: ElementRef, base: &Url) {
        let image = el.value().name() == "img";
        let frame = el.value().name() == "iframe";
        let data: Value = if self.chapter {
            serde_json::from_str(el.attr("data").unwrap_or("")).unwrap_or_default()
        } else {
            Value::Null
        };
        let oid = if data["objectid"].is_null() {
            el.attr("objectid").unwrap_or("").into()
        } else {
            string(&data["objectid"])
        };
        let raw = el.attr("href").or_else(|| el.attr("src")).unwrap_or("");
        let mut name = string(&data["name"]);
        if image {
            self.images += 1;
            let ext = re!(r"(?i)\.(jpe?g|png|gif|webp|bmp)(?:[?#]|$)")
                .captures(raw)
                .map(|m| m[1].to_string())
                .unwrap_or_else(|| "jpg".into());
            name = format!(
                "{}{}.{ext}",
                if self.chapter { "插图" } else { "题图" },
                self.images
            );
        } else if name.is_empty() {
            let label = text(el);
            name = [
                el.attr("filename"),
                el.attr("download"),
                Some(&label),
                el.attr("title"),
            ]
            .into_iter()
            .flatten()
            .find(|s| !s.is_empty())
            .unwrap_or(if self.chapter {
                "章节附件"
            } else {
                "附件"
            })
            .to_string();
        }
        if self.chapter {
            name = clean(&name)
        }
        let blocked = self.blocked
            || ["isdown", "allowdownload"]
                .iter()
                .any(|k| el.attr(k).is_some_and(disabled))
            || ["isdown", "allowDownload", "download"]
                .iter()
                .any(|k| data[k] == false || disabled(&string(&data[k])));
        let doc = re!(r"^[a-zA-Z0-9_-]+$").is_match(&oid)
            && (!self.chapter
                || (frame && matches!(el.attr("module"), Some("downloadfile" | "insertdoc"))));
        let key = if doc {
            oid.clone()
        } else if self.chapter {
            digest(format!("{}{}", name, raw.split('?').next().unwrap_or("")))
        } else {
            digest(&name)
        };
        if !self.chapter {
            self.body.push_str(&format!("【{name}】"))
        }
        if (self.chapter || doc) && !self.seen.insert(key.clone()) {
            return;
        }
        if self.chapter && image {
            self.body.push_str(&format!("【{name}】"))
        }
        let mut version = key.clone();
        let source = if blocked && (self.chapter || !image) {
            Source::Unavailable
        } else if doc {
            Source::Preview(oid)
        } else if !frame
            && (self.chapter || oid.is_empty())
            && let Ok(url) = attachment(base, raw)
        {
            if !self.chapter {
                version = digest(format!(
                    "{}{}",
                    url.origin().ascii_serialization(),
                    url.path()
                ));
            }
            Source::Direct(url)
        } else {
            Source::Unavailable
        };
        self.attachments.push(Attachment {
            name,
            key,
            version,
            source,
        })
    }
    // Extract ordinary text only. Never run card scripts or follow task links.
    fn walk(&mut self, root: ElementRef, base: &Url, depth: usize) {
        if depth > 128 {
            return;
        }
        for child in root.children() {
            if let Some(t) = child.value().as_text() {
                self.body.push_str(t);
                continue;
            }
            let Some(el) = ElementRef::wrap(child) else {
                continue;
            };
            let tag = el.value().name();
            if matches!(
                tag,
                "script" | "style" | "noscript" | "textarea" | "button" | "input"
            ) || el.attr("hidden").is_some()
            {
                continue;
            }
            if el.value().classes().any(|s| {
                matches!(
                    s,
                    "nullpage" | "ans-job-icon" | "mark_answer" | "stuAnswerArea"
                )
            }) {
                continue;
            }
            if tag == "br" {
                self.body.push('\n');
                continue;
            }
            if matches!(tag, "a" | "iframe" | "img") || el.attr("objectid").is_some() {
                let query = if self.chapter {
                    "iframe,img[src],a[download][href],a.btnDown[href]"
                } else {
                    "iframe[objectid],.attach[objectid],a[download][href],a.btnDown[href],img[src]"
                };
                if matches(el, query) {
                    self.attachment(el, base);
                    continue;
                }
                if tag == "iframe" {
                    continue;
                }
            }
            self.walk(el, base, depth + 1);
            if matches!(tag, "p" | "li" | "div")
                || (self.chapter && matches!(tag, "h1" | "h2" | "h3" | "h4" | "tr"))
            {
                self.body.push('\n')
            }
            if self.chapter && matches!(tag, "td" | "th") {
                self.body.push('\t')
            }
        }
    }
    fn take_text(&mut self) -> String {
        let raw = std::mem::take(&mut self.body);
        let spaces = if self.chapter {
            re!(r"[ \u{00a0}]+")
        } else {
            re!(r"[ \t]+")
        };
        let collapsed = spaces.replace_all(&raw, " ");
        re!(r" *\n\s*")
            .replace_all(&collapsed, "\n")
            .trim()
            .to_string()
    }
}
fn question_content(page: &Page) -> Result<Option<Content>> {
    let doc = page.dom();
    let headings: Vec<_> = doc
        .select(&selector(".mark_name,.question-title,.Zy_TItle"))
        .collect();
    if headings.is_empty() {
        if doc
            .select(&selector("input[type=password]"))
            .next()
            .is_some()
            || doc
                .select(&selector("title"))
                .any(|t| re!(r"登录|验证码").is_match(&text(t)))
        {
            return Err(Error::expired());
        }
        return Ok(None);
    }
    let mut result = Content::new(&doc, false);
    let mut questions = Vec::new();
    for title in headings {
        if let Some(parent) = title.parent().and_then(ElementRef::wrap) {
            for el in parent.child_elements() {
                if el == title || matches(el, ".mark_letter,.answerList") {
                    result.walk(el, &page.url, 0);
                    result.body.push('\n');
                } else if matches(el, ".stem_answer") {
                    for option in el.select(&selector(".choice,.answer_p,.answerBg")) {
                        result.walk(option, &page.url, 0);
                        result.body.push('\n')
                    }
                }
            }
        }
        let question = result.take_text();
        if !question.is_empty() {
            questions.push(question)
        }
    }
    result.body = questions.join("\n\n");
    Ok(Some(result))
}
fn card_content(page: &Page, path: &[String]) -> Result<Content> {
    let doc = page.dom();
    let body = doc
        .select(&selector("#pageDiv"))
        .next()
        .ok_or_else(|| Error::invalid("无法读取章节正文"))?;
    let mut result = Content::new(&doc, true);
    result.walk(body, &page.url, 0);
    let body = result.take_text();
    let normalize = |s: &str| {
        re!(r"【插图\d+\.\w+】|[\s\u{200b}\u{feff}\u{2060}]")
            .replace_all(s, "")
            .into_owned()
    };
    let title = |s: &str| {
        re!(r"^(?:\d+(?:\.\d+)*[.、]?|第\d+页)\s+")
            .replace(s, "")
            .into_owned()
    };
    let labels = path
        .iter()
        .flat_map(|s| [normalize(s), normalize(&title(s))])
        .chain(result.attachments.iter().map(|a| normalize(&a.name)))
        .collect::<HashSet<_>>();
    let meaningful = body.lines().any(|line| {
        let text = normalize(line);
        !text.is_empty() && !labels.contains(&text) && !re!(r"^第\d+页$").is_match(&text)
    });
    if meaningful {
        result.body = body;
    }
    Ok(result)
}
async fn preview(session: &Session, base: &Url, id: &str, name: &str) -> Result<Option<Url>> {
    let mut url = base.join("/mooc-ans/ueditorupload/read")?;
    url.query_pairs_mut()
        .extend_pairs([("objectId", id), ("fileOriName", name)]);
    let page = session.text(&url, None).await?;
    let doc = page.dom();
    Ok(attr(
        &doc,
        "a.btnDown[href]:not(.disabled):not([disabled]):not([aria-disabled=true]):not([hidden])",
        "href",
    )
    .and_then(|href| attachment(&page.url, href).ok()))
}
async fn resolve(
    session: &Session,
    course: &Course,
    base: &Url,
    prefix: &str,
    output: &mut Materials,
    content: Content,
) -> Result<()> {
    for part in content.attachments {
        let target = match part.source {
            Source::Direct(url) => Some(url),
            Source::Preview(id) => preview(session, base, &id, &part.name).await?,
            Source::Unavailable => None,
        };
        if let Some(url) = target {
            output.items.push(Item::new(
                course,
                &output.path,
                format!("{prefix}{}", part.key),
                part.name,
                part.version,
                Some(url),
            ))
        } else {
            output.unavailable.push(part.name)
        }
    }
    if !content.chapter && !content.body.is_empty() {
        let body = format!(
            "{}\n\n{}\n",
            output.path.last().map(String::as_str).unwrap_or(""),
            content.body
        );
        let version = digest(&body);
        let name = "题目.txt";
        let mut item = Item::new(
            course,
            &output.path,
            format!("{prefix}text"),
            name.into(),
            version,
            None,
        );
        item.text = Some(body);
        output.items.push(item);
    }
    Ok(())
}
pub async fn homework<S: ScanSink>(
    session: &Session,
    c: &Course,
    dir: &mut S,
) -> std::result::Result<(), S::Error> {
    let start = session.text(&c.url, None).await?;
    let Some((url, _)) = entry(&start, c, false)? else {
        return Ok(());
    };
    let mut next = Some(url);
    let mut visited = HashSet::new();
    let mut jobs = HashSet::new();
    while let Some(url) = next {
        if !visited.insert(url.clone()) || visited.len() > 200 {
            return Err(Error::changed("作业分页异常").into());
        }
        let (list, page) = homework_list(&session.text(&url, None).await?)?;
        next = page;
        for work in list {
            if !jobs.insert(work.id.clone()) {
                continue;
            }
            let mut output = Materials::folder(vec!["作业".into(), work.name.clone()]);
            if let Some(detail) = work.url {
                let page = session.text(&detail, None).await?;
                if let Some(content) = question_content(&page)? {
                    resolve(
                        session,
                        c,
                        &page.url,
                        &format!("work:{}:", work.id),
                        &mut output,
                        content,
                    )
                    .await?;
                }
            }
            if output.items.is_empty() && output.unavailable.is_empty() {
                output.unavailable.push(work.name)
            }
            dir.add(output).await?;
        }
    }
    Ok(())
}
async fn chapter_tabs(
    session: &Session,
    host: &Url,
    c: &Course,
    id: &str,
) -> Result<Option<Vec<(Url, String)>>> {
    let mut address = host.join("/mooc-ans/mycourse/studentstudyAjax")?;
    address.query_pairs_mut().extend_pairs([
        ("courseId", c.course_id.as_str()),
        ("clazzid", &c.class_id),
        ("chapterId", id),
        ("cpi", &c.cpi),
        ("mooc2", "1"),
        ("microTopicId", "0"),
        ("editorPreview", "0"),
        ("cardIndex", "0"),
    ]);
    card_links(&session.text(&address, None).await?, id)
}

// Paginated course cards are presentation details. Keep the page number in
// source IDs for download receipts, not in the user's directory structure.
async fn section_content<S: ScanSink>(
    session: &Session,
    c: &Course,
    id: &str,
    path: &[String],
    tabs: Vec<(Url, String)>,
    mut dir: Option<&mut S>,
) -> std::result::Result<String, S::Error> {
    let mut text = Vec::new();
    for (i, (url, label)) in tabs.into_iter().enumerate() {
        let page = session.text(&url, None).await?;
        let mut labels = path.to_vec();
        labels.push(label);
        let mut content = card_content(&page, &labels)?;
        if !content.body.is_empty() {
            text.push(std::mem::take(&mut content.body));
        }
        if let Some(target) = &mut dir {
            let mut output = Materials::folder(path.to_vec());
            resolve(
                session,
                c,
                &page.url,
                &format!("chapter:{id}:{i}:"),
                &mut output,
                content,
            )
            .await?;
            target.add(output).await?;
        }
    }
    Ok(text.join("\n\n"))
}

async fn chapter_index(session: &Session, course: &Course) -> Result<Option<(Url, Vec<Section>)>> {
    let start = session.text(&course.url, None).await?;
    let Some((url, host)) = entry(&start, course, true)? else {
        return Ok(None);
    };
    Ok(Some((
        host,
        sections(&session.text(&url, None).await?, course)?,
    )))
}

impl Session {
    /// Fetch only the table of contents, without loading any cards or file data.
    pub async fn chapters(&self, course: &Course) -> Result<Vec<Section>> {
        self.check(course)?;
        Ok(chapter_index(self, course)
            .await?
            .map(|(_, list)| list)
            .unwrap_or_default())
    }
}

pub async fn read_section(session: &Session, c: &Course, id: &str) -> Result<String> {
    let changed = || Error::invalid("章节已变化，请重新查询课程");
    let (host, list) = chapter_index(session, c).await?.ok_or_else(changed)?;
    let section = list
        .into_iter()
        .find(|s| s.id.as_deref() == Some(id))
        .ok_or_else(changed)?;
    let tabs = chapter_tabs(session, &host, c, id)
        .await?
        .ok_or_else(changed)?;
    section_content::<crate::Catalog>(session, c, id, &section.path, tabs, None).await
}

pub async fn chapters<S: ScanSink>(
    session: &Session,
    c: &Course,
    dir: &mut S,
) -> std::result::Result<(), S::Error> {
    let Some((host, list)) = chapter_index(session, c).await? else {
        return Ok(());
    };
    for section in list {
        if let Some(id) = section.id {
            if let Some(tabs) = chapter_tabs(session, &host, c, &id).await? {
                let text = section_content(session, c, &id, &section.path, tabs, Some(dir)).await?;
                dir.reading(id, section.path, text);
                continue;
            }
        } else if !section.locked {
            continue;
        }
        let mut locked = Materials::folder(section.path);
        locked.unavailable.push("章节未开放".into());
        dir.add(locked).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{course, page};
    #[test]
    fn only_visible_question_content_is_exported() {
        let html = r#"<h3 class="mark_name">题目内容<img src="//p.ananas.chaoxing.com/q.png">
            <iframe objectid="doc" filename="公开附件.pdf"></iframe><iframe isdown="0" objectid="secret" filename="限阅.doc"></iframe>
            <a href="https://outside.invalid/" download="外部链接">外部</a></h3>
            <div class="mark_letter">A. 选项</div><div class="mark_answer">私人答案</div><textarea>学生作答</textarea>"#;
        let content = question_content(&page(html)).unwrap().unwrap();
        assert!(content.body.contains("A. 选项"));
        assert!(content.body.contains("【题图1.png】"));
        assert!(!content.body.contains("私人答案"));
        assert!(!content.body.contains("学生作答"));
        assert!(matches!(content.attachments[0].source, Source::Direct(_)));
        assert!(matches!(content.attachments[1].source, Source::Preview(_)));
        assert!(matches!(content.attachments[2].source, Source::Unavailable));
        assert!(matches!(content.attachments[3].source, Source::Unavailable));
        assert!(question_content(&page("<title>登录</title>")).is_err());
    }
    #[test]
    fn no_timed_locked_or_submission_requests() {
        let (items, next) = homework_list(&page(
            r#"<ul class="bottomList">
            <li data="/work/task?workId=5"><p class="overHidden2">限时答题</p></li>
            <li data="/work/task?workId=6" aria-disabled="true">锁定</li>
            <li data="/work/submit?workId=7"></li>
            <li data="/work/view?workId=8"><p class="overHidden2">练习</p></li>
            <li data="/work/task?workId=9"><p class="overHidden2">练习</p></li>
            </ul><a href="/next">下一页</a>"#,
        ))
        .unwrap();
        assert!(items[..3].iter().all(|i| i.url.is_none()));
        assert!(items[3].url.is_some());
        assert_ne!(items[3].name, items[4].name);
        assert_eq!(next.unwrap().path(), "/next");
        assert!(homework_list(&page("<title>页面失效</title>")).is_err());
    }
    #[test]
    fn chapters_enforce_course_identity_and_published_cards() {
        let list=sections(&page(r#"<div class="chapter_item"><span class="catalog_num">1</span><a class="clicktitle">基础</a></div>
        <div class="chapter_item" onclick="toOld('1','41','2',0)" title="绪论"><span class="catalog_sbar">1.1</span></div>
        <div class="chapter_item" onclick="toOld('1','42','2',1)" title="锁定"><span class="catalog_sbar">1.2</span></div>
        <div class="chapter_item" onclick="toOld('9','43','2',0)" title="其他课程"></div>"#),&course()).unwrap();
        assert_eq!(list[1].path, ["章节", "1 基础", "1.1 绪论"]);
        assert_eq!(list[1].id.as_deref(), Some("41"));
        assert!(list[2].locked && list[3].locked);
        let tabs = page(
            r#"<input id="cardcount" value="2"><iframe id="iframe" src="/mooc-ans/knowledge/cards?knowledgeid=41&num=0"></iframe>"#,
        );
        assert!(card_links(&tabs, "42").is_err());
        let links = card_links(&tabs, "41").unwrap().unwrap();
        assert_eq!(links.len(), 2);
        assert_eq!(field(&links[1].0, "num"), "1");
        assert!(card_links(&page("章节未解锁"), "41").unwrap().is_none());
    }
    #[test]
    fn card_titles_image_placeholders_and_filenames_are_not_prose() {
        let path = vec!["章节".into(), "1.2 课程简介".into()];
        let html = r#"<div id="pageDiv"><p>课程简介</p><div>&nbsp;&#8203;</div>
            <p>讲义.pdf</p><a download="讲义.pdf" href="/a.pdf">讲义.pdf</a>
            <p><img src="//p.ananas.chaoxing.com/a.jpg"></p>第2页</div>"#;
        let data = card_content(&page(html), &path).unwrap();
        assert!(data.body.is_empty());
        assert_eq!(data.attachments.len(), 2);
        assert_eq!(
            card_content(&page("<div id=pageDiv>请先阅读讲义.pdf。</div>"), &path)
                .unwrap()
                .body,
            "请先阅读讲义.pdf。"
        );
    }
    #[test]
    fn chapters_export_only_eligible_attachments_and_body() {
        let p = page(
            r#"<div id="pageDiv"><p>第一段<br>第二段<img src="//p.ananas.chaoxing.com/a.png"></p>
        <iframe module="downloadfile" data='{"objectid":"slides","name":"课件.ppt"}'></iframe>
        <iframe module="insertdoc" data='{"objectid":"no","name":"限阅.pdf","isdown":0}'></iframe>
        <iframe module="video" src="/player" data='{"name":"视频"}'></iframe>
        <a download="外站" href="https://example.org/test"></a><script>private</script></div>"#,
        );
        let content = card_content(&p, &[]).unwrap();
        assert_eq!(content.body, "第一段\n第二段【插图1.png】");
        assert_eq!(
            content
                .attachments
                .iter()
                .filter(|p| matches!(p.source, Source::Unavailable))
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>(),
            ["限阅.pdf", "视频", "外站"]
        );
        assert!(
            card_content(
                &page("<div id=pageDiv>1&nbsp;标题</div>"),
                &["1 标题".into()]
            )
            .unwrap()
            .body
            .is_empty()
        );
    }
}
