import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  lessonSchema,
  periodSchema,
  revisionSchema,
  timetableTermSchema,
  timetableViewSchema,
  type TimetableData,
  type TimetableView,
} from "../../../src/domain/timetable.js";

const schema = `
CREATE TABLE IF NOT EXISTS timetable_terms(code TEXT PRIMARY KEY, year INTEGER NOT NULL, semester INTEGER NOT NULL, start_date TEXT, max_week INTEGER NOT NULL, checked_at TEXT) STRICT;
CREATE TABLE IF NOT EXISTS timetable_revisions(id INTEGER PRIMARY KEY, term_code TEXT NOT NULL REFERENCES timetable_terms(code), observed_at TEXT NOT NULL, fingerprint TEXT NOT NULL, start_date TEXT, max_week INTEGER NOT NULL, lesson_count INTEGER NOT NULL, added INTEGER NOT NULL, removed INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS timetable_revision_term ON timetable_revisions(term_code,id DESC);
CREATE TABLE IF NOT EXISTS timetable_lessons(revision_id INTEGER NOT NULL REFERENCES timetable_revisions(id), key TEXT NOT NULL, name TEXT NOT NULL, course_code TEXT NOT NULL, teacher TEXT NOT NULL, location TEXT NOT NULL, campus_id TEXT NOT NULL, campus TEXT NOT NULL, day INTEGER, start_period INTEGER, end_period INTEGER, week_text TEXT NOT NULL, note TEXT NOT NULL, PRIMARY KEY(revision_id,key)) STRICT;
CREATE TABLE IF NOT EXISTS timetable_weeks(revision_id INTEGER NOT NULL, lesson_key TEXT NOT NULL, week INTEGER NOT NULL, PRIMARY KEY(revision_id,lesson_key,week), FOREIGN KEY(revision_id,lesson_key) REFERENCES timetable_lessons(revision_id,key)) STRICT;
CREATE TABLE IF NOT EXISTS timetable_periods(revision_id INTEGER NOT NULL REFERENCES timetable_revisions(id),campus_id TEXT NOT NULL,period INTEGER NOT NULL,start_time TEXT NOT NULL,end_time TEXT NOT NULL,PRIMARY KEY(revision_id,campus_id,period)) STRICT;
`;
const revisionColumns =
  "id, term_code AS termCode, observed_at AS observedAt, lesson_count AS lessonCount, added, removed";
export class TimetableRepository {
  constructor(private readonly db: DatabaseSync) {
    db.exec(schema);
  }
  latestTerm(): string | undefined {
    const row = this.db.prepare("SELECT code FROM timetable_terms ORDER BY code DESC LIMIT 1").get();
    return row ? String(row.code) : undefined;
  }

  save(batch: TimetableData[], currentTerm?: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of batch) {
        const data = z
          .object({
            term: timetableTermSchema,
            lessons: z.array(lessonSchema),
            periods: z.array(periodSchema),
          })
          .parse(item);
        const prior = this.db
          .prepare("SELECT start_date FROM timetable_terms WHERE code=?")
          .get(data.term.code);
        data.term.startDate ??=
          typeof prior?.start_date === "string" ? prior.start_date : null;
        const now = new Date().toISOString();
        this.db
          .prepare(
            `INSERT INTO timetable_terms VALUES(?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET start_date=excluded.start_date,max_week=excluded.max_week,checked_at=excluded.checked_at`,
          )
          .run(
            data.term.code,
            data.term.year,
            data.term.semester,
            data.term.startDate,
            data.term.maxWeek,
            now,
          );
        const previous = this.db
          .prepare(
            "SELECT id,fingerprint FROM timetable_revisions WHERE term_code=? ORDER BY id DESC LIMIT 1",
          )
          .get(data.term.code);
        const lessons = [...data.lessons].sort((a, b) =>
          a.key.localeCompare(b.key),
        );
        const periods = [...data.periods].sort(
          (a, b) => a.campusId.localeCompare(b.campusId) || a.period - b.period,
        );
        const fingerprint = createHash("sha256")
          .update(JSON.stringify({ term: data.term, lessons, periods }))
          .digest("hex");
        if (previous?.fingerprint === fingerprint) continue;
        const oldKeys = new Set(
          previous
            ? this.db
                .prepare(
                  "SELECT key FROM timetable_lessons WHERE revision_id=?",
                )
                .all(previous.id!)
                .map((r) => String(r.key))
            : [],
        );
        const newKeys = new Set(lessons.map((l) => l.key));
        const id = Number(
          this.db
            .prepare(
              `INSERT INTO timetable_revisions(term_code,observed_at,fingerprint,start_date,max_week,lesson_count,added,removed) VALUES(?,?,?,?,?,?,?,?)`,
            )
            .run(
              data.term.code,
              now,
              fingerprint,
              data.term.startDate,
              data.term.maxWeek,
              lessons.length,
              lessons.filter((l) => !oldKeys.has(l.key)).length,
              [...oldKeys].filter((k) => !newKeys.has(k)).length,
            ).lastInsertRowid,
        );
        const insert = this.db.prepare(
          "INSERT INTO timetable_lessons VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        );
        const week = this.db.prepare(
          "INSERT INTO timetable_weeks VALUES(?,?,?)",
        );
        for (const l of lessons) {
          insert.run(
            id,
            l.key,
            l.name,
            l.courseCode,
            l.teacher,
            l.location,
            l.campusId,
            l.campus,
            l.day,
            l.startPeriod,
            l.endPeriod,
            l.weekText,
            l.note,
          );
          for (const w of l.weeks) week.run(id, l.key, w);
        }
        const period = this.db.prepare(
          "INSERT INTO timetable_periods VALUES(?,?,?,?,?)",
        );
        for (const p of periods)
          period.run(id, p.campusId, p.period, p.startTime, p.endTime);
      }
      // 某学期偶尔查不到时，保留已经成功同步的较新课表。
      const newest = currentTerm ?? batch.map(item => item.term.code).sort().at(-1);
      if (newest) {
        this.db.prepare(`
          INSERT INTO settings(key,value) VALUES('timetable_current_term',?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value
          WHERE excluded.value > settings.value
        `).run(newest);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  view(termCode?: string, revisionId?: number): TimetableView {
    const terms = z
      .array(timetableTermSchema.extend({ checkedAt: z.string().nullable() }))
      .parse(
        this.db
          .prepare(
            "SELECT code,year,semester,start_date AS startDate,max_week AS maxWeek,checked_at AS checkedAt FROM timetable_terms ORDER BY year DESC,semester DESC",
          )
          .all(),
      );
    const current = this.db
      .prepare("SELECT value FROM settings WHERE key='timetable_current_term'")
      .get();
    const currentTerm = current ? String(current.value) : null;
    const selected = termCode ?? currentTerm ?? terms[0]?.code;
    const term = terms.find((t) => t.code === selected);
    const revisions = z
      .array(revisionSchema)
      .parse(
        this.db
          .prepare(
            `SELECT ${revisionColumns} FROM timetable_revisions WHERE term_code=? ORDER BY id DESC`,
          )
          .all(selected ?? ""),
      );
    const revision =
      revisionId === undefined
        ? revisions[0]
        : revisions.find((r) => r.id === revisionId);
    if (!term || !revision)
      return { currentTerm, terms, snapshot: null, revisions };
    const calendar = this.db
      .prepare(
        "SELECT start_date AS startDate,max_week AS maxWeek FROM timetable_revisions WHERE id=?",
      )
      .get(revision.id)!;
    const lessons = this.db
      .prepare(
        "SELECT key,name,course_code AS courseCode,teacher,location,campus_id AS campusId,campus,day,start_period AS startPeriod,end_period AS endPeriod,week_text AS weekText,note FROM timetable_lessons WHERE revision_id=? ORDER BY day,start_period,name",
      )
      .all(revision.id);
    const weeks = this.db
      .prepare(
        "SELECT lesson_key,week FROM timetable_weeks WHERE revision_id=? ORDER BY week",
      )
      .all(revision.id);
    const byKey = new Map<string, number[]>();
    for (const row of weeks) {
      const key = String(row.lesson_key);
      const values = byKey.get(key) ?? [];
      values.push(Number(row.week));
      byKey.set(key, values);
    }
    const periods = this.db
      .prepare(
        "SELECT campus_id AS campusId,period,start_time AS startTime,end_time AS endTime FROM timetable_periods WHERE revision_id=? ORDER BY campus_id,period",
      )
      .all(revision.id);
    return timetableViewSchema.parse({
      currentTerm,
      terms,
      revisions,
      snapshot: {
        term: { ...term, ...calendar },
        revision,
        lessons: lessons.map((l) => ({
          ...l,
          weeks: byKey.get(String(l.key)) ?? [],
        })),
        periods,
      },
    });
  }
}
