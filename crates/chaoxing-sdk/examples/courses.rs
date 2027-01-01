//! With --features test-support every request is synthetic and in memory.
use chaoxing_sdk::ChaoxingClient;

#[cfg(feature = "test-support")]
fn demo() -> chaoxing_sdk::Fixture {
    use chaoxing_sdk::Fixture;
    Fixture::new(|request| {
        let url = request.url();
        let reply = match (request.method().as_str(), url.path()) {
            ("GET", "/login") => r#"<input id="t" value="true">"#,
            ("POST", "/fanyalogin") => {
                let form =
                    std::str::from_utf8(request.body().unwrap().as_bytes().unwrap()).unwrap();
                assert!(form.contains("password=") && !form.contains("synthetic"));
                r#"{"status":true,"url":"https://i.chaoxing.com/home"}"#
            }
            ("GET", "/home") | ("GET", "/visit/interaction") => "<html></html>",
            ("POST", "/mooc2-ans/visit/courselistdata") => {
                r#"<a href="/stucoursemiddle?courseid=1&amp;clazzid=2&amp;cpi=3">示例课</a>"#
            }
            ("GET", "/stucoursemiddle") => {
                r#"<a data-url="/mycourse/studentcourse">章节</a>
                <iframe src="/coursedata/stu-datalist"></iframe>"#
            }
            ("GET", "/mycourse/studentcourse") => {
                r#"<div class="chapter_item" onclick="toOld('1','41','2',0)" title="绪论"></div>"#
            }
            ("GET", "/mooc-ans/mycourse/studentstudyAjax") => {
                r#"<input id="cardcount" value="1"><iframe id="iframe" src="/mooc-ans/knowledge/cards?knowledgeid=41"></iframe>"#
            }
            ("GET", "/mooc-ans/knowledge/cards") => "<div id=pageDiv>这是一段示例正文。</div>",
            ("GET", "/coursedata/stu-datalist")
                if url.query_pairs().any(|(k, v)| k == "dataId" && v == "5") =>
            {
                r#"<div class="dataBody"><div class="dataBody_td" type="file" id="7" dataname="example.txt"><div class="operate_down"><a href="/download?key=temporary"></a></div></div></div>"#
            }
            ("GET", "/coursedata/stu-datalist") => {
                r#"<div class="dataBody"><div class="dataBody_td" type="afolder" id="5" dataname="讲义"></div></div>"#
            }
            ("GET", "/download") => "example",
            _ => panic!("unexpected course request"),
        };
        Fixture::html(reply)
    })
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = ChaoxingClient::new();
    #[cfg(feature = "test-support")]
    let (client, user, password) = (
        client.with_fixture(demo()),
        String::from("sample"),
        String::from("synthetic"),
    );
    #[cfg(not(feature = "test-support"))]
    let (user, password) = (
        rpassword::prompt_password("学习通账号（隐藏输入） ")?,
        rpassword::prompt_password("学习通密码 ")?,
    );
    let password = zeroize::Zeroizing::new(password);
    let session = client.login(&user, &password).await?;
    let courses = session.courses().await?;
    println!("共读取 {} 门学习通课程", courses.len());
    #[cfg(feature = "test-support")]
    {
        use chaoxing_sdk::ContentKind;
        assert_eq!(courses.len(), 1);
        let course = &courses[0];
        let index = session.chapters(course).await?;
        assert_eq!(index[0].id.as_deref(), Some("41"));
        let chapters = session.catalog(course, ContentKind::Chapters).await?;
        assert_eq!(chapters.readings[0].body, "这是一段示例正文。");
        let tree = session.materials(course).await?;
        let item = &tree.folders[0].files[0];
        assert_eq!(tree.folders[0].id.as_deref(), Some("5"));
        assert_eq!(item.folders, ["讲义"]);
        let other = client.login("another", "synthetic").await?;
        assert!(other.download(item).await.is_err());
        assert!(other.read_section(course, "41").await.is_err());
        let mut stream = session.download(item).await?;
        assert_eq!(stream.info().name, "example.txt");
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next_chunk().await? {
            bytes.extend_from_slice(&chunk);
        }
        assert_eq!(bytes, b"example");
        assert_eq!(stream.bytes_received(), 7);
    }
    Ok(())
}
