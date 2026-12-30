// The sign-in window has its own ephemeral store. Only the school's WebVPN
// session is handed to the parent process, never a CAS password or SMS code.
use super::{COOKIE, GATEWAY};
use std::{
    cell::Cell,
    io::{Read, Write},
    rc::Rc,
    time::{Duration, Instant},
};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    platform::run_return::EventLoopExtRunReturn,
    window::WindowBuilder,
};
use url::Url;
use wry::{PageLoadEvent, WebViewBuilder};

const LOAD_LIMIT: Duration = Duration::from_secs(18);
const TITLE: &str = "北京工业大学 · WebVPN";
fn landing(state: &str) -> String {
    include_str!("landing.html")
        .replace("__GATEWAY__", GATEWAY)
        .replace("__STATE__", state)
}

fn school(url: &Url) -> bool {
    matches!(
        url.origin().ascii_serialization().as_str(),
        GATEWAY | "https://cas.bjut.edu.cn" | "https://uc.bjut.edu.cn"
    ) && url.username().is_empty()
        && url.password().is_none()
}

fn allowed(address: &str) -> bool {
    matches!(address, "about:blank" | "about:srcdoc")
        || Url::parse(address).is_ok_and(|url| school(&url))
}

// The CAS shell loads before its sign-in frame. Report only whether the
// document is visible, without reading or relaying credentials or page text.
const RENDERED: &str = r#"
    (() => {
      if (location.origin === 'https://webvpn.bjut.edu.cn' &&
          /^\/(fingerprint|set-fingerprint|token-login)\/?$/.test(location.pathname)) return;
      const visible = doc => {
        if (!doc?.body || doc.readyState === 'loading') return false;
        const elements = doc.querySelectorAll('form, input, button, canvas, [role="button"], main, h1, h2');
        return Array.from(elements).some(el => el.offsetWidth && el.offsetHeight);
      };
      const shown = visible(document) || Array.from(document.querySelectorAll('iframe')).some(frame => {
        try { return frame.offsetWidth && frame.offsetHeight && visible(frame.contentDocument); }
        catch { return false; }
      });
      if (shown) window.ipc.postMessage('rendered');
    })();
"#;

pub fn open() -> Result<(), Box<dyn std::error::Error>> {
    let mut hello = [0u8; 8];
    if std::io::stdin().read_exact(&mut hello).is_err() || &hello != b"BJUTVPN1" {
        return Ok(());
    }
    let mut events = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("北京工业大学 · WebVPN · 正在连接")
        .with_inner_size(tao::dpi::LogicalSize::new(1040., 740.))
        .build(&events)?;
    let ready = Rc::new(Cell::new(false));
    let signed_in = ready.clone();
    let loaded = Rc::new(Cell::new(false));
    let flag = loaded.clone();
    let rendered = Rc::new(Cell::new(false));
    let visible = rendered.clone();
    let started = Rc::new(Cell::new(false));
    let navigating = started.clone();
    let builder = WebViewBuilder::new()
        .with_incognito(true)
        .with_html(landing("loading"))
        .with_navigation_handler(|s| allowed(&s))
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_ipc_handler(move |msg| {
            if msg.uri().scheme_str() != Some("https") {
                return;
            }
            match (
                msg.uri().authority().map(|s| s.as_str()),
                msg.body().as_str(),
            ) {
                (Some("webvpn.bjut.edu.cn"), "signed-in") => signed_in.set(true),
                (Some("webvpn.bjut.edu.cn" | "cas.bjut.edu.cn" | "uc.bjut.edu.cn"), "rendered") => {
                    visible.set(true)
                }
                _ => (),
            }
        })
        .with_on_page_load_handler(move |event, address| {
            let Ok(url) = Url::parse(&address) else {
                return;
            };
            if !school(&url) {
                return;
            }
            match event {
                PageLoadEvent::Started => navigating.set(true),
                PageLoadEvent::Finished
                    if url.origin().ascii_serialization() == GATEWAY
                        && matches!(url.path(), "/" | "/index.html" | "/portal" | "/portal/") =>
                {
                    flag.set(true)
                }
                _ => (),
            }
        });
    #[cfg(not(target_os = "linux"))]
    let view = builder.build(&window)?;
    #[cfg(target_os = "linux")]
    let view = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().ok_or("WebVPN 窗口不可用")?)?
    };
    let deadline = Instant::now() + Duration::from_secs(300);
    let mut waiting = Some(Instant::now() + LOAD_LIMIT);
    let mut next_check = Instant::now();
    events.run_return(|event, _, flow| {
        *flow = ControlFlow::WaitUntil(deadline.min(Instant::now() + Duration::from_millis(250)));
        if matches!(
            event,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
        ) || Instant::now() >= deadline
        {
            *flow = ControlFlow::Exit;
            return;
        }
        if started.replace(false) {
            waiting.get_or_insert_with(|| Instant::now() + LOAD_LIMIT);
            window.set_title("北京工业大学 · WebVPN · 正在连接");
        }
        if rendered.replace(false) {
            waiting = None;
            window.set_title(TITLE);
        }
        let now = Instant::now();
        if let Some(limit) = waiting {
            if now >= limit {
                waiting = None;
                window.set_title("北京工业大学 · WebVPN · 连接超时");
                let _ = view.load_html(&landing("retry"));
            } else if now >= next_check {
                next_check = now + Duration::from_millis(500);
                let _ = view.evaluate_script(RENDERED);
            }
        }
        if loaded.replace(false) {
            // The landing page can set a guest cookie. Wait for a signed-in user
            // before closing the window. The parent independently verifies ownership.
            let _ = view.evaluate_script(r#"
                if (location.origin === 'https://webvpn.bjut.edu.cn') {
                    const probe = () => fetch('/user/info', { redirect:'error', credentials:'same-origin', cache:'no-store' })
                        .then(r => r.ok ? r.json() : null)
                        .then(user => { if (user?.username) window.ipc.postMessage('signed-in'); })
                        .catch(() => {});
                    probe();
                    window.addEventListener('hashchange', probe, { once:true });
                }
            "#);
        } else if ready.replace(false)
            && let Ok(cookies) = view.cookies_for_url(GATEWAY)
                && let Some(ticket) = cookies
                    .iter()
                    .find(|c| c.name() == COOKIE && c.domain().is_some_and(|d| d.trim_start_matches('.') == "webvpn.bjut.edu.cn"))
        {
            let _ = std::io::stdout().lock().write_all(ticket.value().as_bytes());
            *flow = ControlFlow::Exit;
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_school_pages_and_builtin_frames_can_navigate() {
        for page in [
            GATEWAY,
            "https://cas.bjut.edu.cn/login",
            "https://uc.bjut.edu.cn/",
            "about:blank",
            "about:srcdoc",
        ] {
            assert!(allowed(page));
        }
        for page in [
            "about:config",
            "data:text/html,hi",
            "http://webvpn.bjut.edu.cn/",
            "https://foo@webvpn.bjut.edu.cn/",
            "https://cas.bjut.edu.cn.example.org/",
            "https://webvpn.bjut.edu.cn:4321/",
        ] {
            assert!(!allowed(page));
        }
    }
}
