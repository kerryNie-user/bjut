use crate::{
    Error, Result,
    platform::{Vault, command, credential_err, output},
};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};
use zeroize::Zeroizing;

impl Vault {
    fn secret(self, action: &str, name: &str) -> Command {
        let mut cmd = command("/usr/bin/secret-tool");
        cmd.arg(action);
        if action == "store" {
            cmd.arg(match self {
                Self::Academic => "--label=BJUT 教务账号",
                Self::My => "--label=BJUT MY 账号",
                Self::Network => "--label=BJUT 校园网账号",
                Self::Learning => "--label=BJUT 学习通账号",
                Self::WebVpn => "--label=BJUT WebVPN",
                Self::Github => "--label=BJUT GitHub",
            });
        }
        cmd.args(["service", self.service(), "account", name]);
        cmd
    }

    async fn lookup(self, name: &str) -> Result<Option<Zeroizing<String>>> {
        let result = output(self.secret("lookup", name).stderr(Stdio::piped()), 30)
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

    pub async fn has(self, name: &str) -> Result<bool> {
        Ok(self.lookup(name).await?.is_some())
    }
    pub async fn read(self, name: &str) -> Result<Zeroizing<String>> {
        self.lookup(name).await?.ok_or_else(credential_err)
    }
    pub async fn save(self, name: &str, password: &str) -> Result<()> {
        let mut child = self
            .secret("store", name)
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
                "请解锁系统保存的密码后重试",
            ));
        }
        Ok(())
    }
    pub async fn delete(self, name: &str) -> Result<()> {
        if !self.has(name).await? {
            return Ok(());
        }
        let result = output(&mut self.secret("clear", name), 30).await?;
        if result.status.success() {
            Ok(())
        } else {
            Err(credential_err())
        }
    }
}
