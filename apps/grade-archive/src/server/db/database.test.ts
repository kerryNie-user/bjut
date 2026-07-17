import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { createDatabase } from "./database.js";

describe("database migrations", () => {
  it("records the Numbers removal migration and rebuilds legacy tables", () => {
    const directory = mkdtempSync(join(tmpdir(), "grade-archive-db-"));
    const databasePath = join(directory, "grades.sqlite");
    let legacy: DatabaseSync | null = new DatabaseSync(databasePath);
    try {
      legacy.exec(`
        CREATE TABLE courses (
          id TEXT PRIMARY KEY,
          external_id TEXT UNIQUE,
          dedupe_key TEXT NOT NULL UNIQUE,
          course_code TEXT,
          name TEXT NOT NULL,
          term_code TEXT NOT NULL,
          term_name TEXT NOT NULL,
          score_numeric REAL,
          score_text TEXT,
          credits REAL NOT NULL,
          category TEXT,
          inclusion_status TEXT NOT NULL CHECK(inclusion_status IN ('included', 'excluded', 'pending')),
          inclusion_source TEXT NOT NULL CHECK(inclusion_source IN ('numbers_import', 'manual', 'rule')),
          source TEXT NOT NULL CHECK(source IN ('numbers', 'excel', 'csv', 'jwgl')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) STRICT;
        CREATE TABLE rank_snapshots (
          id INTEGER PRIMARY KEY,
          term_code TEXT NOT NULL,
          rank INTEGER NOT NULL,
          cohort_size INTEGER NOT NULL,
          recorded_at TEXT NOT NULL,
          source TEXT NOT NULL
        ) STRICT;
      `);
      legacy.prepare(`
        INSERT INTO courses (
          id, external_id, dedupe_key, course_code, name, term_code, term_name,
          score_numeric, score_text, credits, category, inclusion_status, inclusion_source, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run("numbers", null, "2024|math|5.5000", null, "高等数学", "2024-2025-1", "大一上", 89, "89", 5.5, null, "included", "numbers_import", "numbers");
      legacy.prepare(`
        INSERT INTO courses (
          id, external_id, dedupe_key, course_code, name, term_code, term_name,
          score_numeric, score_text, credits, category, inclusion_status, inclusion_source, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run("official", "official", "2024|CS101|3.0000", "CS101", "程序设计", "2024-2025-1", "2024-2025-1", 95, "95", 3, "学科基础必修课", "included", "rule", "jwgl");
      legacy.close();
      legacy = null;

      const migrated = createDatabase(databasePath);
      const tables = migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
      const courses = migrated.prepare("SELECT id, source, inclusion_source FROM courses ORDER BY id").all();
      const migration = migrated.prepare("SELECT id FROM schema_migrations WHERE id = ?").get("drop_numbers_and_ranks");
      const courseSql = migrated.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'courses'").get();
      migrated.close();

      expect(tables).toEqual([
        { name: "courses" },
        { name: "schema_migrations" },
        { name: "settings" },
        { name: "sync_runs" },
      ]);
      expect(courses).toEqual([{ id: "official", source: "jwgl", inclusion_source: "rule" }]);
      expect(migration).toEqual({ id: "drop_numbers_and_ranks" });
      expect(String((courseSql as { sql: string }).sql)).not.toContain("'numbers'");
      expect(String((courseSql as { sql: string }).sql)).not.toContain("numbers_import");
    } finally {
      legacy?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
