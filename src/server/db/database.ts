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
`;

const courseTableDefinition = `
  CREATE TABLE courses_next (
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
  migrateDropNumbersAndRanks(database);
  return database;
}

function hasMigration(database: DatabaseSync, id: string): boolean {
  return database.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(id) !== undefined;
}

function migrateDropNumbersAndRanks(database: DatabaseSync): void {
  const id = "drop_numbers_and_ranks";
  if (hasMigration(database, id)) return;
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(courseTableDefinition);
    database.exec(`
      INSERT INTO courses_next (
        id, external_id, dedupe_key, course_code, name, term_code, term_name,
        score_numeric, score_text, credits, category,
        inclusion_status, inclusion_source, source, created_at, updated_at
      )
      SELECT
        id, external_id, dedupe_key, course_code, name, term_code, term_name,
        score_numeric, score_text, credits, category,
        inclusion_status,
        CASE WHEN inclusion_source = 'manual' THEN 'manual' ELSE 'rule' END,
        source, created_at, updated_at
      FROM courses
      WHERE source IN ('excel', 'csv', 'jwgl')
    `);
    database.exec("DROP TABLE courses");
    database.exec("ALTER TABLE courses_next RENAME TO courses");
    database.exec("DROP TABLE IF EXISTS rank_snapshots");
    database.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run(id);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
