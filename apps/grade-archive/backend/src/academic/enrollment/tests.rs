use super::*;
use crate::{
    academic::Session,
    json,
    tests::{call, fixture},
};
use axum::{Form, extract::OriginalUri};
use parking_lot::Mutex;
use portal::Index;
use std::{collections::BTreeMap, time::Duration};
use tokio::task::JoinHandle;

fn index(round: u8) -> String {
    let active = u8::from(round != 0);
    format!(
        r#"
     <input type=hidden id=iskxk value="{active}">
     <input type=hidden id=xxdm value="10005">
     <input type=hidden id=xh value="demo">
     <input type=hidden id=xkxnm value="2026">
     <input type=hidden id=xkxqm value="12">
     <input type=hidden id=xkmcjzxskcs value="10">
     <input type=hidden id=jzxkf value="0">
     <input type=hidden id=xkzgmc value="50">
     <input type=hidden id=xkzgxf value="50">
     <ul id=nav_tab>
       <a onclick="queryCourse(this,'01','control{round}','2024','eng','')">主修课程</a>
       <a onclick="queryCourse(this,'30','campus{round}','2024','eng','')">校选专业课</a>
       <a onclick="queryCourse(this,'10','general{round}','2024','eng','')">通识选修课</a>
     </ul>"#
    )
}

fn display(round: u8, open: bool) -> String {
    let cap = u8::from(round == 2);
    let active = u8::from(open);
    format!(
        r#"
        <input type=hidden id=xklc value="{round}">
        <input type=hidden id=xkkssj value="2024-12-25 08:00:00">
        <input type=hidden id=xkjssj value="2099-01-01 16:30:00">
        <input type=hidden id=sfkxk value="1">
        <input type=hidden id=sfktk value="1">
        <input type=hidden id=sfkhk value="0">
        <input type=hidden id=xkly value="1">
        <input type=hidden id=rwlx value="1">
        <input type=hidden id=rlkz value="{cap}">
        <input type=hidden id=cdrlkz value="0">
        <input type=hidden id=rlzlkz value="0">
        <input type=hidden id=sfqzxk value="0">
        <input type=hidden id=isinxksj value="{active}">
        <input type=hidden id=isInylsj value="1">
        <input type=hidden id=bxqzgxkxf value="0">
        <input type=hidden id=bxqzgxkmc value="0">
        <input type=hidden id=kklxpx value="501">"#
    )
}

const CLASS: &str = "(2026-2027-2)-A112-01";
const CAMPUS_CLASS: &str = "(2026-2027-2)-B105-01";
const FRIDAY: &str = "星期五第1-2节{1-16周}";
type FormData = BTreeMap<String, String>;
struct School {
    round: u8,
    open: bool,
    schedule: &'static str,
    teacher: &'static str,
    nature: &'static str,
    count: usize,
    campus_count: usize,
    roster: Vec<Value>,
    reads: Vec<FormData>,
    index_count: usize,
    other_term: bool,
    challenge: bool,
    denied: Option<u16>,
    multi_page: bool,
    delayed_catalog: Option<Arc<tokio::sync::Notify>>,
}

type Backend = Arc<Mutex<School>>;
async fn route(
    State(s): State<Backend>,
    OriginalUri(url): OriginalUri,
    Form(form): Form<FormData>,
) -> String {
    let mut r = s.lock();
    let round = r.round;
    let campus = form.get("kklxdm").is_some_and(|c| c == "30");
    let (code, class, count) = if campus {
        ("B105", CAMPUS_CLASS, r.campus_count)
    } else {
        ("A112", CLASS, r.count)
    };
    let section_id = format!("id{round}");
    let path = url.path();
    if path.ends_with("_cxZzxkYzbIndex.html") {
        r.index_count += 1;
        if r.challenge {
            return "<div>请输入验证码</div>".into();
        }
        if r.other_term {
            return index(round).replace("2026", "2027");
        }
        return index(round);
    }
    if path.ends_with("_cxZzxkYzbDisplay.html") {
        return display(round, r.open);
    }
    if path.ends_with("_cxZzxkYzbChoosedDisplay.html") {
        return json!(r.roster).to_string();
    }
    if path.ends_with("_cxZzxkYzbPartDisplay.html") {
        let (code, class, kcrow) = if r.multi_page && form["kspage"] == "17" {
            ("A113", "(2026-2027-2)-A113-02", 17)
        } else {
            (code, class, if r.multi_page { 16 } else { 1 })
        };
        r.reads.push(form);
        return json!({"flag":"1","tmpList":[{"kcmc":"示例课","kch":code,"jxbmc":class,
           "kch_id":format!("course{round}"),"jxb_id":section_id,"xf":"2.0","xxkbj":"0",
           "kcrow":kcrow.to_string(),"cxbj":"0","fxbj":"0","jxbzls":"1","kklxdm":"01"}]})
        .to_string();
    }
    if path.ends_with("_cxJxbWithKchZzxkYzb.html") {
        return json!([{"jxb_id":section_id,
          "jsxx":format!("internal/{}/讲师",r.teacher),"jxbrl":"20","yxzrs":count,
          "xqumc":"本部","jxdd":"1教101","sksj":r.schedule,"kcxzmc":r.nature}])
        .to_string();
    }
    panic!("unexpected portal endpoint {path}");
}

fn chosen(code: &str, class: &str, when: &str) -> Value {
    json!({"kcmc":"示例课","kch":code,"jxbmc":class,"sksj":when,"xf":"2.0","kklxpx":"501"})
}

struct Site {
    _tmp: tempfile::TempDir,
    app: App,
    state: Backend,
    handle: JoinHandle<()>,
}
impl Drop for Site {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn site() -> Site {
    let (root, app) = fixture();
    app.db.set("username", "demo").unwrap();
    let state = Arc::new(Mutex::new(School {
        round: 1,
        open: true,
        schedule: FRIDAY,
        teacher: "教师甲",
        nature: "专业选修课",
        count: 8,
        campus_count: 10,
        roster: vec![],
        reads: vec![],
        index_count: 0,
        other_term: false,
        challenge: false,
        denied: None,
        multi_page: false,
        delayed_catalog: None,
    }));
    let guard = state.clone();
    let router = Router::new()
        .fallback(route)
        .with_state(state.clone())
        .layer(axum::middleware::from_fn(
            move |request: axum::extract::Request, next: axum::middleware::Next| {
                let (denied, lag) = {
                    let school = guard.lock();
                    let lag = school
                        .delayed_catalog
                        .clone()
                        .filter(|_| request.uri().path().ends_with("_cxZzxkYzbPartDisplay.html"))
                        .map(|signal| (signal, school.reads.len()));
                    (school.denied, lag)
                };
                async move {
                    if let Some(code) = denied {
                        return axum::response::Response::builder()
                            .status(code)
                            .body(axum::body::Body::empty())
                            .unwrap();
                    }
                    let response = next.run(request).await;
                    if let Some((signal, n)) = lag {
                        if n == 0 {
                            // Let the second, damaged response arrive first.
                            signal.notified().await;
                            tokio::time::sleep(Duration::from_millis(60)).await;
                        } else {
                            signal.notify_one();
                            return axum::response::Response::new(axum::body::Body::from("{"));
                        }
                    }
                    response
                }
            },
        ));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = url::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let handle = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    *app.academics.enrollment.access.lock().await = Access::for_test(
        "demo",
        Session {
            base,
            http: http.into(),
        },
    );
    Site {
        _tmp: root,
        app,
        state,
        handle,
    }
}

impl Site {
    async fn get(&self) -> Value {
        call(&self.app, "/api/enrollment", "GET", json!({})).await.1
    }
    async fn search(&self, category: &str) -> Value {
        let (code, value) = call(
            &self.app,
            "/api/enrollment/search",
            "POST",
            json!({"category":category,"day":5,"keyword":"示例"}),
        )
        .await;
        assert_eq!(code, 200, "{value}");
        value
    }
}
#[test]
fn unknown_window_is_not_permission_and_identity_must_match() {
    assert!(Index::parse(&index(0), "demo").unwrap().is_none());
    assert!(
        Index::parse("<div class='nodata'>当前时间不可选课</div>", "demo")
            .unwrap()
            .is_none()
    );
    assert!(Index::parse(&index(1), "other").is_err());
    assert!(Index::parse("<p>maintenance</p>", "demo").is_err());
    assert!(
        Index::parse("<p>不在选课时间范围内</p>", "demo")
            .unwrap()
            .is_none()
    );
    assert!(Index::parse("<script>alert('当前时间不可选课')</script>", "demo").is_err());
    assert!(Index::parse(&index(1).replace("queryCourse(", "malformed("), "demo").is_err());
    assert!(Index::parse("<p>请输入验证码</p>", "demo").is_err());
}

#[test]
fn weeks_periods_and_all_meetings_matter() {
    let chosen_list = Roster::parse(
        &json!([chosen(
            "Z",
            "(2026-2027-2)-Z-1",
            "星期五第2-3节{2-16周(双)}"
        )]),
        "2026-2027-2",
    )
    .unwrap();
    let mut row = Section {
        id: String::new(),
        category: Category::Major,
        code: "A112".into(),
        class_name: CLASS.into(),
        name: "示例课".into(),
        credits: "2".into(),
        teacher: "甲".into(),
        campus: "本部".into(),
        room: "".into(),
        schedule: "星期五第1-2节{1-15周(单)}".into(),
        capacity: 20,
        count: 21,
        capped: false,
        chosen: false,
        conflict: None,
        restriction: None,
        note: "".into(),
    };
    assert!(chosen_list.conflict(&row).is_none());
    row.schedule = "星期一第3-4节{1-8周}<br />星期五第2节{12周}".into();
    assert!(chosen_list.conflict(&row).is_some());
    row.schedule = "星期五第4-5节{1-16周}".into();
    assert!(chosen_list.conflict(&row).is_none());
    assert!(meetings("星期五第1节{2周}<br/>待排").is_err());
    assert!(Roster::parse(&json!([chosen("A112", CLASS, "--")]), "2027-2028-1").is_err());
}

#[tokio::test]
async fn main_tab_filters_required_classes_and_other_tabs_keep_their_own_category() {
    for (category, nature, expected) in [
        ("major", "专业必修课", 0),
        ("major", "学科基础选修课,专业选修课", 1),
        ("campus", "专业选修课", 1),
        ("general", "通识教育选修课", 1),
    ] {
        let site = site().await;
        site.state.lock().nature = nature;
        let result = site.search(category).await;
        assert_eq!(result["search"]["rows"].as_array().unwrap().len(), expected);
        if expected > 0 {
            assert_eq!(result["search"]["rows"][0]["category"], category);
        }
    }
}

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
        let result = portal::read_pair(original, retry, Duration::from_millis(3)).await;
        assert_eq!(result.unwrap(), "original");
    }
}

#[tokio::test]
async fn both_read_attempts_share_one_result_and_access_denial_stops_immediately() {
    let never = std::future::pending::<Result<i32>>();
    let shortly = Duration::from_millis(3);
    assert_eq!(
        portal::read_pair(never, async { Ok(2) }, shortly)
            .await
            .unwrap(),
        2
    );
    let start = tokio::time::Instant::now();
    assert_eq!(
        portal::read_pair(async { Err(Error::remote()) }, async { Ok(3) }, shortly)
            .await
            .unwrap(),
        3
    );
    assert!(start.elapsed() >= shortly);
    for code in [401, 403, 429] {
        let result = portal::read_pair(
            async { super::super::session::check_access(code) },
            async { panic!("replayed blocked request") },
            shortly,
        )
        .await;
        assert!(!portal::transient(&result.unwrap_err()));
    }
    let result = portal::read_pair(
        std::future::pending::<Result<()>>(),
        async { super::super::session::check_access(429) },
        shortly,
    )
    .await;
    assert_eq!(result.unwrap_err().code, "JWGL_RATE_LIMITED");
}

#[tokio::test]
async fn same_search_rejoins_after_disconnect_and_does_not_repeat_portal_requests() {
    let site = site().await;
    let app = site.app.clone();
    let first = tokio::spawn(async move {
        call(
            &app,
            "/api/enrollment/search",
            "POST",
            json!({"category":"major","day":5,"keyword":"示例"}),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(3), async {
        while site.state.lock().index_count == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    first.abort();
    assert_eq!(site.get().await["reading"], true);
    let replica = site.search("major").await;
    assert!(replica.get("reading").is_none());
    assert_eq!(replica, site.get().await);
    let s = site.state.lock();
    assert_eq!(s.index_count, 1);
    assert_eq!(s.reads.len(), 1);
}

#[tokio::test]
async fn timetable_refresh_uses_only_this_accounts_calendar_and_actual_roster() {
    let site = site().await;
    let catalog = site.search("major").await;
    let term = catalog["term"].as_str().unwrap();
    {
        let db = site.app.db.lock();
        db.execute(
            "INSERT INTO timetable_terms(code,year,semester,max_week) VALUES(?,2026,2,21)",
            [term],
        )
        .unwrap();
        db.execute(
            "INSERT INTO reminder_term_owners(term,owner) VALUES(?,?)",
            params![term, digest("other")],
        )
        .unwrap();
    }
    site.state.lock().roster = vec![
        chosen(
            "A112",
            CLASS,
            "星期五第1-2节{1-16周(单)}<br>星期三第3-4节{2-16周(双)}",
        ),
        chosen("B105", CAMPUS_CLASS, "未排课"),
    ];
    let refresh = || async {
        let (status, data) = call(&site.app, "/api/enrollment/timetable", "POST", json!({})).await;
        assert_eq!(status, 200, "{data}");
        data
    };
    let first = refresh().await;
    assert_eq!(first["timetable"]["weeks"], 16);
    site.app
        .db
        .lock()
        .execute("UPDATE reminder_term_owners SET owner=?", [digest("demo")])
        .unwrap();
    let next = refresh().await;
    let grid = &next["timetable"];
    assert_eq!(grid["weeks"], 21);
    assert_eq!(grid["periods"], 12);
    let meetings = &grid["courses"][0]["meetings"];
    assert_eq!(meetings[0]["weeks"], json!([1, 3, 5, 7, 9, 11, 13, 15]));
    assert_eq!(meetings[1]["day"], 3);
    assert_eq!(meetings[1]["weeks"], json!([2, 4, 6, 8, 10, 12, 14, 16]));
    assert_eq!(grid["courses"][1]["meetings"], json!([]));
    assert_eq!(next["search"]["rows"][0]["chosen"], true);
    assert_eq!(next["search"]["unscheduled"], 1);
    site.app.db.set("username", "other").unwrap();
    assert!(site.get().await["timetable"].is_null());
    let state = site.state.lock();
    assert_eq!(state.reads.len(), 1);
}

#[tokio::test]
async fn slow_catalog_keeps_original_alive_across_a_truncated_http_retry() {
    let site = site().await;
    site.state.lock().delayed_catalog = Some(Arc::new(tokio::sync::Notify::new()));
    let start = tokio::time::Instant::now();
    let result = tokio::time::timeout(Duration::from_secs(12), site.search("major"))
        .await
        .unwrap();
    assert!(start.elapsed() >= Duration::from_secs(5));
    assert_eq!(result["search"]["rows"].as_array().unwrap().len(), 1);
    assert_eq!(result, site.get().await);
    let school = site.state.lock();
    assert_eq!(school.index_count, 1);
    assert_eq!(school.reads.len(), 2);
    assert_eq!(school.reads[0], school.reads[1]);
}

async fn subscribe(app: &App) -> axum::body::BodyDataStream {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;
    let request = Request::builder()
        .uri("/api/enrollment/events")
        .header("host", "127.0.0.1:4319")
        .body(Body::empty())
        .unwrap();
    let response = crate::router(app.clone(), None)
        .oneshot(request)
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "text/event-stream");
    assert!(
        response.headers()["cache-control"]
            .to_str()
            .unwrap()
            .contains("no-store")
    );
    response.into_body().into_data_stream()
}

async fn event(stream: &mut axum::body::BodyDataStream) -> Value {
    use futures_util::StreamExt;
    let bytes = tokio::time::timeout(Duration::from_secs(8), stream.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let data = std::str::from_utf8(&bytes)
        .unwrap()
        .trim()
        .strip_prefix("data:")
        .unwrap()
        .trim();
    serde_json::from_str(data).unwrap()
}

#[tokio::test]
async fn loading_progress_follows_actual_detail_reads_and_clears_after_completion() {
    let site = site().await;
    let mut stream = subscribe(&site.app).await;
    assert_eq!(event(&mut stream).await["kind"], "idle");
    let (results, messages) = tokio::join!(site.search("major"), async {
        let mut reported = vec![];
        loop {
            let next = event(&mut stream).await;
            if next["kind"] == "idle" {
                break;
            }
            assert_eq!(next["kind"], "loading");
            assert!(next.get("owner").is_none());
            reported.push(next);
        }
        reported
    });
    assert_eq!(results["search"]["rows"].as_array().unwrap().len(), 1);
    assert!(
        messages
            .iter()
            .any(|m| m["message"] == "加载教学班" && m["total"] == 1 && m["completed"] == 0)
    );
    assert!(site.get().await.get("loading").is_none());
    let school = site.state.lock();
    assert_eq!(school.index_count, 1);
    assert_eq!(school.reads.len(), 1);
}

#[tokio::test]
async fn a_second_viewer_receives_current_progress_only_for_the_same_account() {
    let site = site().await;
    let signal = progress::Activity::new(&site.app, "demo");
    signal.loading("追加教学班", 3, 16);
    let mut stream = subscribe(&site.app).await;
    let first = event(&mut stream).await;
    assert_eq!(
        first,
        json!({"kind":"loading","message":"追加教学班","completed":3,"total":16})
    );
    site.app.db.set("username", "other").unwrap();
    let mut other = subscribe(&site.app).await;
    assert_eq!(event(&mut other).await, json!({"kind":"idle"}));
    drop(signal);
    assert_eq!(event(&mut stream).await["kind"], "idle");
    assert!(site.state.lock().reads.is_empty());
}

#[tokio::test]
async fn append_checks_cursor_and_closed_catalog_keeps_last_result() {
    let site = site().await;
    site.state.lock().multi_page = true;
    let first = site.search("major").await;
    assert_eq!(first["search"]["more"], true);
    let cursor = json!({"revision":first["revision"]});
    let next = call(&site.app, "/api/enrollment/more", "POST", cursor.clone())
        .await
        .1;
    assert_eq!(next["search"]["rows"][1]["code"], "A113");
    assert_eq!(next["search"]["more"], false);
    assert_eq!(
        call(&site.app, "/api/enrollment/more", "POST", cursor)
            .await
            .0,
        409
    );
    site.state.lock().round = 0;
    let closed = site.search("major").await;
    assert_eq!(closed["notice"], "暂未开放");
    assert_eq!(closed["search"], next["search"]);
    assert_eq!(site.state.lock().reads.len(), 2);
}

#[tokio::test]
async fn invalid_filters_do_not_contact_the_portal() {
    let site = site().await;
    for query in [
        json!({"category":"major","day":8,"keyword":""}),
        json!({"category":"general","day":0,"keyword":"","extra":true}),
    ] {
        assert_eq!(
            call(&site.app, "/api/enrollment/search", "POST", query)
                .await
                .0,
            400
        );
    }
    assert_eq!(site.state.lock().index_count, 0);
}

#[test]
fn webvpn_tabs_accept_only_one_known_handler_for_the_same_student() {
    let page = index(1)
        .replace(
            "queryCourse(",
            "var vpn_return;eval(vpn_rewrite_js((function () { queryCourse(",
        )
        .replace(
            "')\">",
            "') }).toString().slice(14, -2), 1));return vpn_return;\">",
        );
    assert!(Index::parse(&page, "demo").unwrap().is_some());
    assert!(Index::parse(&page, "other").is_err());
    for invalid in [
        "other(",
        "other();queryCourse(",
        "queryCourse('x');queryCourse(",
    ] {
        assert!(Index::parse(&page.replace("queryCourse(", invalid), "demo").is_err());
    }
}
