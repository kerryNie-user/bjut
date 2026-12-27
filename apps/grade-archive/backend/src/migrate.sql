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
WHERE source IN ('excel', 'csv', 'jwgl');
DROP TABLE courses;
ALTER TABLE courses_next RENAME TO courses;
DROP TABLE IF EXISTS rank_snapshots;
INSERT INTO schema_migrations(id) VALUES('drop_numbers_and_ranks');
