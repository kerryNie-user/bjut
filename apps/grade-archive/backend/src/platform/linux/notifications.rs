use crate::{
    Result, platform,
    reminders::{Notice, unavailable},
};

pub async fn check(_: bool) -> Result<()> {
    platform::run(
        "/usr/bin/gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.freedesktop.Notifications",
            "--object-path",
            "/org/freedesktop/Notifications",
            "--method",
            "org.freedesktop.Notifications.GetCapabilities",
        ],
        6,
    )
    .await
    .map(|_| ())
    .map_err(|_| unavailable())
}
pub async fn send(notice: &Notice) -> Result<()> {
    // Desktop daemons may interpret the message body as Pango markup.
    let body = notice
        .body
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    platform::run(
        "/usr/bin/notify-send",
        &[
            "--app-name=BJUT",
            "--icon=bjut",
            "--expire-time=0",
            "--",
            &notice.title,
            &body,
        ],
        8,
    )
    .await
    .map(|_| ())
    .map_err(|_| unavailable())
}
