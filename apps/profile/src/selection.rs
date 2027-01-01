//! Read the desktop's existing service selections. Opening this profile never
//! initializes a database, applies migrations, or changes the active account.
use super::{
    ACADEMIC_USER, Error, LEARNING_POINTER, LearningCredentials, LearningPointer, MY_USER,
    NETWORK_USER, Result, Vault, data_dir, gateway_preference,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use std::{env, path::PathBuf};
use zeroize::Zeroizing;

#[derive(Clone, PartialEq, Eq)]
pub struct Profile {
    database: PathBuf,
    learning: PathBuf,
}

impl Profile {
    pub fn current() -> Self {
        let dir = data_dir("GradeArchive");
        Self {
            database: env::var_os("GRADE_ARCHIVE_DATABASE")
                .map(PathBuf::from)
                .unwrap_or_else(|| dir.join("grades.sqlite")),
            learning: dir.join("learning").join(LEARNING_POINTER),
        }
    }

    fn open(&self) -> Result<Option<Connection>> {
        if !self.database.try_exists()? {
            return Ok(None);
        }
        let db = Connection::open_with_flags(&self.database, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| Error::Unavailable)?;
        db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")
            .map_err(|_| Error::Unavailable)?;
        Ok(Some(db))
    }

    pub fn selection(&self, vault: Vault) -> Result<Option<Selection>> {
        let (key, revision) = match vault {
            Vault::Academic | Vault::WebVpn => (ACADEMIC_USER, "login_revision"),
            Vault::My => (MY_USER, "my_revision"),
            Vault::Network => (NETWORK_USER, "network_revision"),
            Vault::Learning => return self.learning_selection(),
            Vault::Github => return Err(Error::Invalid),
        };
        let Some(db) = self.open()? else {
            return Ok(None);
        };
        let record: Option<(String, Option<String>)> = db.query_row(
            "SELECT value, (SELECT value FROM settings WHERE key=?2) FROM settings WHERE key=?1",
            [key, revision],
            |row| Ok((row.get(0)?, row.get(1)?))
        ).optional().map_err(|_| Error::Unavailable)?;
        let Some((account, revision)) = record.filter(|(account, _)| !account.is_empty()) else {
            return Ok(None);
        };
        if account.len() > 256 || account.trim().is_empty() || account.chars().any(char::is_control)
        {
            return Err(Error::Invalid);
        }
        Ok(Some(Selection {
            profile: self.clone(),
            vault,
            account,
            revision,
        }))
    }

    fn learning_selection(&self) -> Result<Option<Selection>> {
        if !self.learning.try_exists()? {
            return Ok(None);
        }
        if std::fs::metadata(&self.learning)?.len() > 4096 {
            return Err(Error::Unavailable);
        }
        let file = Zeroizing::new(std::fs::read(&self.learning)?);
        // Older plaintext files can only be migrated by the desktop.
        let pointer = LearningPointer::parse(&file).ok_or(Error::Unavailable)?;
        Ok(Some(Selection {
            profile: self.clone(),
            vault: Vault::Learning,
            account: pointer.slot,
            revision: None,
        }))
    }

    pub fn gateway(&self, owner: &str) -> Result<Option<Selection>> {
        let Some(selection) = self
            .selection(Vault::WebVpn)?
            .filter(|s| s.account == owner)
        else {
            return Ok(None);
        };
        let db = self.open()?.ok_or(Error::Changed)?;
        let disabled: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1')",
                [gateway_preference(owner)],
                |r| r.get(0),
            )
            .map_err(|_| Error::Unavailable)?;
        Ok((!disabled).then_some(selection))
    }
}

// No Debug or serialization for a login or a local account selection.
#[derive(Clone, PartialEq, Eq)]
pub struct Selection {
    profile: Profile,
    vault: Vault,
    account: String,
    revision: Option<String>,
}

pub struct Login {
    pub username: Zeroizing<String>,
    pub secret: Zeroizing<String>,
}

impl Selection {
    pub fn check_current(&self) -> Result<()> {
        if self.profile.selection(self.vault)?.as_ref() == Some(self) {
            Ok(())
        } else {
            Err(Error::Changed)
        }
    }

    pub async fn read(&self) -> Result<Login> {
        self.read_with(async |v, key| v.read(key).await).await
    }

    async fn read_with(
        &self,
        read: impl AsyncFn(Vault, &str) -> Result<Zeroizing<String>>,
    ) -> Result<Login> {
        self.check_current()?;
        let secret = read(self.vault, &self.account).await?;
        self.check_current()?;
        if self.vault == Vault::Learning {
            let mut data: LearningCredentials = serde_json::from_str(&secret)?;
            if !data.valid() {
                return Err(Error::Invalid);
            }
            return Ok(Login {
                username: std::mem::take(&mut data.phone).into(),
                secret: std::mem::take(&mut data.password).into(),
            });
        }
        if secret.is_empty() || secret.contains('\0') {
            return Err(Error::Invalid);
        }
        Ok(Login {
            username: self.account.clone().into(),
            secret,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn setup() -> (tempfile::TempDir, Profile) {
        let d = tempfile::tempdir().unwrap();
        let p = Profile {
            database: d.path().join("grades.sqlite"),
            learning: d.path().join("credentials.json"),
        };
        (d, p)
    }

    #[tokio::test]
    async fn read_only_service_selection_and_revocation() -> Result<()> {
        let (_dir, p) = setup();
        assert!(p.selection(Vault::My)?.is_none());
        assert!(!p.database.exists());
        let db = Connection::open(&p.database).unwrap();
        db.execute_batch(
            "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO settings VALUES('username','school'),('my_username','campus'),
            ('my_revision','v1'),('network_username',''),('login_revision','v2');",
        )
        .unwrap();
        assert!(
            p.open()?
                .unwrap()
                .execute("DELETE FROM settings", [])
                .is_err()
        );
        assert!(p.selection(Vault::Network)?.is_none());
        assert!(p.selection(Vault::Github).is_err());
        assert!(p.gateway("campus")?.is_none());
        assert!(p.gateway("school")?.is_some());
        db.execute(
            "INSERT INTO settings VALUES(?,'1')",
            [gateway_preference("school")],
        )
        .unwrap();
        assert!(p.gateway("school")?.is_none());

        let my = p.selection(Vault::My)?.unwrap();
        let login = my
            .read_with(async |vault, name| {
                assert!(vault == Vault::My);
                assert_eq!(name, "campus");
                Ok("example".to_string().into())
            })
            .await?;
        assert_eq!(login.username.as_str(), "campus");
        assert_eq!(login.secret.as_str(), "example");
        let locked = my.read_with(async |_, _| Err(Error::Unavailable)).await;
        assert!(matches!(locked, Err(Error::Unavailable)));
        let stale = my
            .read_with(async |_, _| {
                db.execute("UPDATE settings SET value='v3' WHERE key='my_revision'", [])
                    .unwrap();
                Ok("obsolete".to_string().into())
            })
            .await;
        assert!(matches!(stale, Err(Error::Changed)));
        db.execute(
            "UPDATE settings SET value='new' WHERE key='my_username'",
            [],
        )
        .unwrap();
        let replacement = p.selection(Vault::My)?.unwrap();
        assert!(my.check_current().is_err());
        db.execute("DELETE FROM settings WHERE key='my_username'", [])
            .unwrap();
        assert!(p.selection(Vault::My)?.is_none());
        assert!(replacement.check_current().is_err());
        Ok(())
    }

    #[tokio::test]
    async fn learning_uses_only_the_current_secure_slot_without_a_database() -> Result<()> {
        let (_dir, p) = setup();
        fs::write(
            &p.learning,
            br#"{"phone":"13800000000","password":"legacy"}"#,
        )?;
        assert!(p.selection(Vault::Learning).is_err());
        let slot = uuid::Uuid::new_v4().to_string();
        fs::write(
            &p.learning,
            serde_json::to_vec(&LearningPointer { slot: slot.clone() })?,
        )?;
        let selected = p.selection(Vault::Learning)?.unwrap();
        let login = selected
            .read_with(async |vault, key| {
                assert!(vault == Vault::Learning);
                assert_eq!(key, slot);
                Ok(String::from(r#"{"phone":"13800000000","password":"example"}"#).into())
            })
            .await?;
        assert_eq!(login.username.as_str(), "13800000000");
        assert_eq!(login.secret.as_str(), "example");
        fs::remove_file(&p.learning)?;
        assert!(selected.check_current().is_err());
        assert!(!p.database.exists());
        Ok(())
    }
}
