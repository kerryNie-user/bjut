use super::{Credentials, Learning};
use crate::{Error, Result, platform::Vault};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

const FILE: &str = "credentials.json";
const FAILED: &str = "学习通凭据未迁移，原文件已保留。请解锁系统凭据存储后重试。";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pointer {
    slot: String,
}

impl Pointer {
    fn parse(raw: &[u8]) -> Option<Self> {
        let p: Self = serde_json::from_slice(raw).ok()?;
        let id = Uuid::parse_str(&p.slot).ok()?;
        (p.slot == id.to_string()).then_some(p)
    }
}

trait Store {
    async fn put(&self, key: &str, value: &str) -> Result<()>;
    async fn get(&self, key: &str) -> Result<Zeroizing<String>>;
    async fn remove(&self, key: &str) -> Result<()>;
}

impl Store for Vault {
    async fn put(&self, key: &str, value: &str) -> Result<()> {
        self.save(key, value).await
    }
    async fn get(&self, key: &str) -> Result<Zeroizing<String>> {
        self.read(key).await
    }
    async fn remove(&self, key: &str) -> Result<()> {
        self.delete(key).await
    }
}

fn parse(raw: &[u8]) -> Result<Credentials> {
    serde_json::from_slice(raw)
        .ok()
        .filter(Credentials::valid)
        .ok_or_else(|| Error::invalid("学习通凭据无法读取，请在设置中重新登录"))
}

impl Learning {
    fn credential_file(&self) -> Result<Option<Zeroizing<Vec<u8>>>> {
        match std::fs::read(self.dir.join(FILE)) {
            Ok(raw) => Ok(Some(Zeroizing::new(raw))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    // Callers hold the learning operation guard. Stage a new slot so even a
    // failed verification during an account switch leaves the old entry usable.
    async fn replace_login(&self, store: &impl Store, value: &Credentials) -> Result<()> {
        let old = self.credential_file()?;
        let previous = old.as_deref().and_then(|raw| Pointer::parse(raw));
        let p = Pointer {
            slot: Uuid::new_v4().to_string(),
        };
        let raw = Zeroizing::new(serde_json::to_string(value)?);
        let result = async {
            store.put(&p.slot, &raw).await?;
            if *store.get(&p.slot).await? != *raw || self.credential_file()? != old {
                return Err(Error::conflict("学习通凭据校验失败"));
            }
            self.write(FILE, &serde_json::to_vec(&p)?)
        }
        .await;
        if result.is_err() {
            let _ = store.remove(&p.slot).await;
            return Err(Error::new(
                500,
                "LEARNING_VAULT",
                "无法保存到系统凭据存储，原有配置未更改。请解锁后重试。",
            ));
        }
        if let Some(prior) = previous {
            let _ = store.remove(&prior.slot).await;
        }
        self.inner.lock().vault_warning = None;
        Ok(())
    }
    async fn load_login(&self, store: &impl Store) -> Result<Option<Credentials>> {
        let Some(raw) = self.credential_file()? else {
            return Ok(None);
        };
        if let Some(p) = Pointer::parse(&raw) {
            let saved = store.get(&p.slot).await.map_err(|_| {
                Error::new(
                    500,
                    "LEARNING_VAULT",
                    "无法读取学习通账号，请解锁系统凭据存储或重新登录。",
                )
            })?;
            return parse(saved.as_bytes()).map(Some);
        }
        let value = parse(&raw)?;
        if self.replace_login(store, &value).await.is_err() {
            self.inner.lock().vault_warning = Some(FAILED);
        }
        Ok(Some(value))
    }
    pub fn saved_scope(&self) -> Result<Option<String>> {
        Ok(self
            .credential_file()?
            .map(|raw| crate::digest(raw.as_slice())))
    }
    pub(super) async fn credentials(&self) -> Result<Option<Credentials>> {
        self.load_login(&Vault::Learning).await
    }
    pub(super) async fn save_login(&self, value: &Credentials) -> Result<()> {
        self.replace_login(&Vault::Learning, value).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        collections::HashMap,
    };
    #[derive(Default)]
    struct Fake {
        values: RefCell<HashMap<String, String>>,
        bad: Cell<bool>,
    }
    impl Store for Fake {
        async fn put(&self, k: &str, v: &str) -> Result<()> {
            self.values.borrow_mut().insert(k.into(), v.into());
            Ok(())
        }
        async fn get(&self, k: &str) -> Result<Zeroizing<String>> {
            let mut s = self
                .values
                .borrow()
                .get(k)
                .cloned()
                .ok_or_else(Error::internal)?;
            if self.bad.get() {
                s.push('_')
            }
            Ok(Zeroizing::new(s))
        }
        async fn remove(&self, k: &str) -> Result<()> {
            self.values.borrow_mut().remove(k);
            Ok(())
        }
    }
    fn sample() -> Credentials {
        Credentials {
            phone: "13800000000".into(),
            password: "测试 / 密码 with spaces".into(),
        }
    }
    #[tokio::test]
    async fn safe_migration_rotation_and_recovery() -> Result<()> {
        let d = tempfile::tempdir()?;
        let l = Learning::new(d.path().to_owned());
        let vault = Fake::default();
        let data = serde_json::to_vec(&sample())?;
        assert!(l.load_login(&vault).await?.is_none());
        l.write(FILE, &data)?;
        vault.bad.set(true);
        assert!(l.load_login(&vault).await?.is_some());
        assert_eq!(std::fs::read(d.path().join(FILE))?, data);
        assert!(vault.values.borrow().is_empty() && l.inner.lock().vault_warning.is_some());
        vault.bad.set(false);
        l.load_login(&vault).await?;
        let marker = std::fs::read(d.path().join(FILE))?;
        assert!(Pointer::parse(&marker).is_some());
        assert!(!String::from_utf8_lossy(&marker).contains("13800000000"));
        assert!(l.inner.lock().vault_warning.is_none());
        assert_eq!(
            l.load_login(&vault).await?.unwrap().password,
            sample().password
        );
        vault.bad.set(true);
        assert!(l.replace_login(&vault, &sample()).await.is_err());
        assert_eq!(std::fs::read(d.path().join(FILE))?, marker);
        vault.bad.set(false);
        let mut next = sample();
        next.password = "updated".into();
        l.replace_login(&vault, &next).await?;
        assert_eq!(vault.values.borrow().len(), 1);
        assert_eq!(l.load_login(&vault).await?.unwrap().password, "updated");
        Ok(())
    }
    #[tokio::test]
    #[ignore = "temporary isolated learning and academic records in the system vault"]
    async fn separate_service_roundtrip() -> Result<()> {
        let d = tempfile::tempdir()?;
        let l = Learning::new(d.path().to_owned());
        l.write(FILE, &serde_json::to_vec(&sample())?)?;
        l.credentials().await?;
        let p = Pointer::parse(&std::fs::read(d.path().join(FILE))?).ok_or_else(Error::internal)?;
        let result = async {
            if Vault::Academic.has(&p.slot).await?
                || l.credentials().await?.ok_or_else(Error::internal)?.password != sample().password
            {
                return Err(Error::internal());
            }
            Ok(())
        }
        .await;
        Vault::Learning.delete(&p.slot).await?;
        assert!(!Vault::Learning.has(&p.slot).await?);
        result
    }
}
