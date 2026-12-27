use crate::{
    Error, Result,
    platform::{command, credential_err, output},
};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};
use zeroize::Zeroizing;

fn secret(action: &str, name: &str) -> Command {
    let mut cmd = command("/usr/bin/secret-tool");
    cmd.arg(action);
    if action == "store" {
        cmd.arg("--label=BJUT 教务账号");
    }
    cmd.args(["service", "cn.local.grade-archive", "account", name]);
    cmd
}

async fn lookup(name: &str) -> Result<Option<Zeroizing<String>>> {
    let result = output(secret("lookup", name).stderr(Stdio::piped()), 30)
        .await
        .map_err(|_| credential_err())?;
    if result.status.code() == Some(1) && result.stderr.is_empty() {
        return Ok(None);
    }
    if !result.status.success() {
        return Err(credential_err());
    }
    let value = String::from_utf8(result.stdout).map_err(|_| credential_err())?;
    Ok(Some(Zeroizing::new(value)))
}

pub async fn has(name: &str) -> Result<bool> {
    Ok(lookup(name).await?.is_some())
}
pub async fn read(name: &str) -> Result<Zeroizing<String>> {
    lookup(name).await?.ok_or_else(credential_err)
}
pub async fn save(name: &str, password: &str) -> Result<()> {
    let mut child = secret("store", name)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|_| credential_err())?;
    let mut input = child.stdin.take().ok_or_else(credential_err)?;
    input.write_all(password.as_bytes()).await?;
    drop(input);
    let status = tokio::time::timeout(Duration::from_secs(60), child.wait())
        .await
        .map_err(|_| credential_err())??;
    if !status.success() {
        return Err(Error::new(
            500,
            "CREDENTIAL_STORE_ERROR",
            "请解锁桌面密钥环后重试",
        ));
    }
    Ok(())
}
pub async fn delete(name: &str) -> Result<()> {
    if !has(name).await? {
        return Ok(());
    }
    let result = output(&mut secret("clear", name), 30).await?;
    if result.status.success() {
        Ok(())
    } else {
        Err(credential_err())
    }
}
