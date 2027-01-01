use crate::{Error, Result, Value};
use parking_lot::{Mutex, MutexGuard};
use rusqlite::{Connection, OptionalExtension, Params, types::ValueRef};
use std::path::Path;

pub struct Db(Mutex<Connection>);
impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)?
        }
        let mut db = Connection::open(path)?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")?;
        let tx = db.transaction()?;
        tx.execute_batch(include_str!("schema.sql"))?;
        if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE id='drop_numbers_and_ranks')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            tx.execute_batch(include_str!("migrate.sql"))?;
        }
        // Bind legacy schedules once. Changing accounts must not retarget reminder history.
        if let Some(user) = get(&tx, "username")?.filter(|v| !v.is_empty()) {
            tx.execute("INSERT OR IGNORE INTO reminder_term_owners(term,owner) SELECT code,? FROM timetable_terms", [crate::digest(user)])?;
        }
        tx.commit()?;
        Ok(Self(Mutex::new(db)))
    }
    // Never retain a synchronous database guard across an await.
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        self.0.lock()
    }
    pub fn get(&self, key: &str) -> Result<Option<String>> {
        get(&self.lock(), key)
    }
    pub fn setting(&self, key: &str, default: &str) -> Result<String> {
        Ok(self.get(key)?.unwrap_or_else(|| default.to_string()))
    }
    pub fn username(&self) -> Result<String> {
        self.setting(bjut_profile::ACADEMIC_USER, "")
    }
    pub fn base(&self) -> Result<String> {
        self.setting("base_url", "https://jwglxt.bjut.edu.cn/")
    }
    pub fn set(&self, key: &str, value: &str) -> Result<()> {
        set(&self.lock(), key, value)
    }
}
pub fn get(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db
        .query_row("SELECT value FROM settings WHERE key=?", [key], |r| {
            r.get(0)
        })
        .optional()?)
}
pub fn set(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key,value])?;
    Ok(())
}
pub fn rows(db: &Connection, sql: &str, params: impl Params) -> Result<Vec<Value>> {
    let mut stmt = db.prepare_cached(sql)?;
    let keys: Vec<_> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let mut cursor = stmt.query(params)?;
    let mut out = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut record = serde_json::Map::new();
        for (i, key) in keys.iter().enumerate() {
            let value = match row.get_ref(i)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => n.into(),
                ValueRef::Real(n) => n.into(),
                ValueRef::Text(t) => std::str::from_utf8(t)
                    .map_err(|_| Error::internal())?
                    .into(),
                ValueRef::Blob(_) => return Err(Error::internal()),
            };
            record.insert(key.clone(), value);
        }
        out.push(Value::Object(record));
    }
    Ok(out)
}
