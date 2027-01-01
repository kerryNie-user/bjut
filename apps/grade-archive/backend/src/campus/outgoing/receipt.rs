// Only digests and delivery state survive a restart. Reserve the request
// immediately before delivery, after address checks and attachment uploads.
use crate::{App, Error, Result, digest};
use rusqlite::OptionalExtension;

pub(super) struct Receipt {
    key: String,
    fingerprint: String,
}
pub(super) fn uncertain() -> Error {
    Error::new(
        502,
        "MAIL_UNCERTAIN",
        "暂时无法确认是否发出，请先查看已发送",
    )
}

impl Receipt {
    pub fn new(owner: &str, id: &str, fingerprint: String) -> Self {
        Self {
            key: digest(format!("{owner}\0{id}")),
            fingerprint,
        }
    }
    pub fn sent(&self, app: &App) -> Result<bool> {
        let row = app
            .db
            .lock()
            .query_row(
                "SELECT fingerprint,state FROM mail_receipts WHERE key=?",
                [&self.key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        match row {
            None => Ok(false),
            Some((fp, _)) if fp != self.fingerprint => {
                Err(Error::invalid("邮件内容已变化，请重新发送"))
            }
            Some((_, state)) if state == "sent" => Ok(true),
            Some((_, state)) if state == "rejected" => {
                Err(Error::invalid("邮件未被接受，请检查后重新发送"))
            }
            _ => Err(uncertain()),
        }
    }
    pub fn reserve(&self, app: &App) -> Result<bool> {
        let db = app.db.lock();
        db.execute(
            "DELETE FROM mail_receipts WHERE created_at < unixepoch()-2592000",
            [],
        )?;
        Ok(db.execute(
            "INSERT OR IGNORE INTO mail_receipts(key,fingerprint,state) VALUES(?,?,'pending')",
            [&self.key, &self.fingerprint],
        )? == 1)
    }
    pub fn finish(&self, app: &App, state: &str) -> Result<()> {
        app.db.lock().execute(
            "UPDATE mail_receipts SET state=? WHERE key=? AND fingerprint=?",
            [state, &self.key, &self.fingerprint],
        )?;
        Ok(())
    }
}
