use crate::{
    Result, platform,
    reminders::{Notice, unavailable},
};

async fn run(mode: &str, notice: Option<&Notice>) -> Result<()> {
    let app = std::env::current_exe().map_err(|_| unavailable())?;
    let helper = app
        .parent()
        .ok_or_else(unavailable)?
        .join("BJUT.app/Contents/MacOS/BJUTNotify");
    let mut command = platform::command(helper.to_str().ok_or_else(unavailable)?);
    command.arg(mode);
    platform::notification_command(
        &mut command,
        notice,
        if mode == "authorize" { 120 } else { 12 },
    )
    .await
}
pub async fn check(ask: bool) -> Result<()> {
    run(if ask { "authorize" } else { "status" }, None).await
}
pub async fn send(notice: &Notice) -> Result<()> {
    run("send", Some(notice)).await
}
