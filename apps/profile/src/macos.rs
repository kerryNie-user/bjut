use crate::{Error, Result, Vault, command, credential_err, output};
use std::{process::Stdio, time::Duration};
use tokio::io::AsyncWriteExt;
use zeroize::Zeroizing;
impl Vault {
    pub async fn has(self, name: &str) -> Result<bool> {
        match output(
            command("/usr/bin/security").args([
                "find-generic-password",
                "-s",
                self.service(),
                "-a",
                name,
            ]),
            30,
        )
        .await?
        .status
        .code()
        {
            Some(0) => Ok(true),
            Some(44) => Ok(false),
            _ => Err(credential_err()),
        }
    }
    pub async fn read(self, name: &str) -> Result<Zeroizing<String>> {
        // -w presents non-ASCII data as unlabelled hex. -g distinguishes
        // encoded bytes from an ASCII password that happens to look like hex.
        let output = output(
            command("/usr/bin/security")
                .args([
                    "find-generic-password",
                    "-s",
                    self.service(),
                    "-a",
                    name,
                    "-g",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::piped()),
            90,
        )
        .await
        .map_err(|_| credential_err())?;
        let ok = output.status.success();
        let secret = Zeroizing::new(output.stderr);
        if !ok {
            return Err(credential_err());
        }
        let raw = std::str::from_utf8(&secret)
            .map_err(|_| credential_err())?
            .trim_end_matches(['\r', '\n'])
            .strip_prefix("password: ")
            .ok_or_else(credential_err)?;
        let data = if let Some(text) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
            text.to_string()
        } else if let Some(encoded) = raw
            .strip_prefix("0x")
            .and_then(|s| s.split_whitespace().next())
        {
            String::from_utf8(hex::decode(encoded).map_err(|_| credential_err())?)
                .map_err(|_| credential_err())?
        } else {
            return Err(credential_err());
        };
        if data.is_empty() {
            return Err(credential_err());
        }
        Ok(Zeroizing::new(data))
    }
    pub async fn save(self, name: &str, password: &str) -> Result<()> {
        // Keep the password off the command line and out of diagnostics.
        if name.contains(['\n', '\r', '\0', '"', '\\']) {
            return Err(Error::Invalid);
        }
        let mut p = command("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = Zeroizing::new(format!(
            "add-generic-password -U -s {} -a \"{name}\" -X {}\n",
            self.service(),
            hex::encode(password)
        ));
        let mut pipe = p.stdin.take().ok_or_else(credential_err)?;
        pipe.write_all(input.as_bytes()).await?;
        drop(pipe);
        let result = tokio::time::timeout(Duration::from_secs(90), p.wait_with_output())
            .await
            .map_err(|_| credential_err())??;
        if !result.status.success() || !result.stderr.is_empty() || !self.has(name).await? {
            return Err(credential_err());
        }
        Ok(())
    }
    pub async fn delete(self, name: &str) -> Result<()> {
        if matches!(
            output(
                command("/usr/bin/security").args([
                    "delete-generic-password",
                    "-s",
                    self.service(),
                    "-a",
                    name
                ]),
                60
            )
            .await?
            .status
            .code(),
            Some(0 | 44)
        ) {
            Ok(())
        } else {
            Err(credential_err())
        }
    }
}
