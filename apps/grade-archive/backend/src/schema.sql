CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  external_id TEXT UNIQUE,
  dedupe_key TEXT NOT NULL UNIQUE,
  course_code TEXT,
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  term_code TEXT NOT NULL CHECK(length(trim(term_code)) > 0),
  term_name TEXT NOT NULL CHECK(length(trim(term_name)) > 0),
  score_numeric REAL,
  score_text TEXT,
  credits REAL NOT NULL CHECK(credits > 0),
  category TEXT,
  inclusion_status TEXT NOT NULL CHECK(inclusion_status IN ('included', 'excluded', 'pending')),
  inclusion_source TEXT NOT NULL CHECK(inclusion_source IN ('manual', 'rule')),
  source TEXT NOT NULL CHECK(source IN ('excel', 'csv', 'jwgl')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'failed')),
  fetched_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TABLE IF NOT EXISTS timetable_terms(code TEXT PRIMARY KEY, year INTEGER NOT NULL, semester INTEGER NOT NULL, start_date TEXT, max_week INTEGER NOT NULL, checked_at TEXT) STRICT;
CREATE TABLE IF NOT EXISTS timetable_revisions(id INTEGER PRIMARY KEY, term_code TEXT NOT NULL REFERENCES timetable_terms(code), observed_at TEXT NOT NULL, fingerprint TEXT NOT NULL, start_date TEXT, max_week INTEGER NOT NULL, lesson_count INTEGER NOT NULL, added INTEGER NOT NULL, removed INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS timetable_revision_term ON timetable_revisions(term_code,id DESC);
CREATE TABLE IF NOT EXISTS timetable_lessons(revision_id INTEGER NOT NULL REFERENCES timetable_revisions(id), key TEXT NOT NULL, name TEXT NOT NULL, course_code TEXT NOT NULL, teacher TEXT NOT NULL, location TEXT NOT NULL, campus_id TEXT NOT NULL, campus TEXT NOT NULL, day INTEGER, start_period INTEGER, end_period INTEGER, week_text TEXT NOT NULL, note TEXT NOT NULL, PRIMARY KEY(revision_id,key)) STRICT;
CREATE TABLE IF NOT EXISTS timetable_weeks(revision_id INTEGER NOT NULL, lesson_key TEXT NOT NULL, week INTEGER NOT NULL, PRIMARY KEY(revision_id,lesson_key,week), FOREIGN KEY(revision_id,lesson_key) REFERENCES timetable_lessons(revision_id,key)) STRICT;
CREATE TABLE IF NOT EXISTS timetable_periods(revision_id INTEGER NOT NULL REFERENCES timetable_revisions(id),campus_id TEXT NOT NULL,period INTEGER NOT NULL,start_time TEXT NOT NULL,end_time TEXT NOT NULL,PRIMARY KEY(revision_id,campus_id,period)) STRICT;

CREATE TABLE IF NOT EXISTS exam_snapshots (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL CHECK(length(trim(username)) > 0),
  term_code TEXT NOT NULL,
  current_term TEXT NOT NULL,
  terms TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  exams TEXT NOT NULL,
  UNIQUE(username, term_code)
) STRICT;

CREATE TABLE IF NOT EXISTS learning_preferences (
  owner TEXT PRIMARY KEY, preferences TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS learning_selections (
  owner TEXT PRIMARY KEY, course_ids TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS learning_directories (
  library TEXT NOT NULL, course_id TEXT NOT NULL, directory TEXT NOT NULL,
  PRIMARY KEY(library, course_id)
) STRICT;

-- Only successful imports advance these watermarks. A change can be claimed by one visible tab.
CREATE TABLE IF NOT EXISTS change_baselines (
  owner TEXT NOT NULL, stream TEXT NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(owner, stream)
) STRICT;
CREATE TABLE IF NOT EXISTS pending_changes (
  owner TEXT NOT NULL, stream TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(owner, stream, target)
) STRICT;

-- Keep notifications scoped to the user who synced the timetable.
CREATE TABLE IF NOT EXISTS reminder_term_owners (
  term TEXT PRIMARY KEY REFERENCES timetable_terms(code) ON DELETE CASCADE,
  owner TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS reminder_tasks (
  library TEXT NOT NULL, task_id TEXT NOT NULL, starts INTEGER NOT NULL, title TEXT NOT NULL,
  PRIMARY KEY(library, task_id)
) STRICT;
CREATE TABLE IF NOT EXISTS reminder_receipts (
  identifier TEXT PRIMARY KEY, starts INTEGER NOT NULL
) STRICT;

-- Keep the last read-only catalog and timetable per account and term.
CREATE TABLE IF NOT EXISTS enrollment_queries (
  owner TEXT NOT NULL, term TEXT NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(owner, term)
) STRICT;

CREATE TABLE IF NOT EXISTS refresh_state (
  scope TEXT NOT NULL,
  task TEXT NOT NULL,
  succeeded_at INTEGER,
  retry_at INTEGER,
  PRIMARY KEY(scope, task)
) STRICT;

CREATE TABLE IF NOT EXISTS github_links (
  owner TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  vault_key TEXT,
  starred INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS github_wishes (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  github_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  attempted INTEGER NOT NULL DEFAULT 0,
  issue INTEGER,
  delivered_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS github_outbox ON github_wishes(owner,github_id,retry_at) WHERE issue IS NULL;

CREATE TABLE IF NOT EXISTS mail_receipts (
    key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending', 'sent', 'rejected')),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS mail_contact_names (
    owner TEXT NOT NULL,
    contact TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (owner, contact)
) STRICT;
