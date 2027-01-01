//! Read-only discovery. Opening an SDK client does not enumerate adapters.
use crate::{Error, Result, transport::Interface};
use std::{process::Stdio, time::Duration};
use tokio::process::Command;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod os;
#[cfg(windows)]
#[path = "windows.rs"]
mod os;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod os;
pub use os::*;
fn command(path: &str) -> Command {
    let mut c = Command::new(path);
    #[cfg(windows)]
    c.creation_flags(0x08000000);
    c.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    c
}
async fn output(c: &mut Command, secs: u64) -> Result<std::process::Output> {
    tokio::time::timeout(Duration::from_secs(secs), c.output())
        .await
        .map_err(|_| Error::internal())?
        .map_err(Into::into)
}
#[cfg(unix)]
async fn run(file: &str, args: &[&str], secs: u64) -> Result<String> {
    let o = output(command(file).args(args), secs).await?;
    if !o.status.success() {
        return Err(Error::internal());
    }
    Ok(String::from_utf8_lossy(&o.stdout)
        .trim_end_matches(['\r', '\n'])
        .to_string())
}
