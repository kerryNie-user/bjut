import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const schema = `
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
    inclusion_source TEXT NOT NULL CHECK(inclusion_source IN ('numbers_import', 'manual', 'rule')),
    source TEXT NOT NULL CHECK(source IN ('numbers', 'excel', 'csv', 'jwgl')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) STRICT;

  CREATE TABLE IF NOT EXISTS rank_snapshots (
    id INTEGER PRIMARY KEY,
    term_code TEXT NOT NULL,
    rank INTEGER NOT NULL CHECK(rank > 0),
    cohort_size INTEGER NOT NULL CHECK(cohort_size > 0),
    recorded_at TEXT NOT NULL,
    source TEXT NOT NULL,
    UNIQUE(term_code, source)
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
`;

export function defaultDatabasePath(): string {
  return join(homedir(), "Library", "Application Support", "GradeArchive", "grades.sqlite");
}

export function createDatabase(path = defaultDatabasePath()): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }

  const database = new DatabaseSync(path);
  database.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") {
    database.exec("PRAGMA journal_mode = WAL");
  }
  database.exec(schema);
  return database;
}
