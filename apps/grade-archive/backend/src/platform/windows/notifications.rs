use crate::{Result, platform, reminders::Notice};

async fn run(notice: Option<&Notice>) -> Result<()> {
    let mut command = platform::command("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        include_str!("notifications.ps1"),
    ]);
    platform::notification_command(&mut command, notice, 15).await
}
pub async fn check(_: bool) -> Result<()> {
    run(None).await
}
pub async fn send(notice: &Notice) -> Result<()> {
    run(Some(notice)).await
}
