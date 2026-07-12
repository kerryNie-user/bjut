import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { Course, InclusionStatus } from "../../domain/course.js";
import { inclusionStatusForCategory, isInclusionEditable } from "../../domain/course-inclusion.js";
import { DataIntegrityError, InvalidCourseError } from "../../domain/errors.js";

const courseRowSchema = z.object({
  id: z.string(),
  external_id: z.string().nullable(),
  course_code: z.string().nullable(),
  name: z.string(),
  term_code: z.string(),
  term_name: z.string(),
  score_numeric: z.number().nullable(),
  score_text: z.string().nullable(),
  credits: z.number(),
  category: z.string().nullable(),
  inclusion_status: z.enum(["included", "excluded", "pending"]),
  inclusion_source: z.enum(["numbers_import", "manual", "rule"]),
  source: z.enum(["numbers", "excel", "csv", "jwgl"]),
});

function normalizeKeyPart(value: string): string {
  return value.trim().toLocaleLowerCase("zh-CN").replaceAll(/\s+/g, "");
}

export function courseDedupeKey(course: Course): string {
  const identity = course.courseCode === null ? normalizeKeyPart(course.name) : course.courseCode;
  return `${course.termCode}|${identity}|${course.credits.toFixed(4)}`;
}

export class CourseRepository {
  constructor(private readonly database: DatabaseSync) {}

  count(): number {
    const row = this.database.prepare("SELECT COUNT(*) AS count FROM courses").get();
    const parsed = z.object({ count: z.number().int().nonnegative() }).parse(row);
    return parsed.count;
  }

  list(): Course[] {
    const rows = this.database
      .prepare(`
        SELECT id, external_id, course_code, name, term_code, term_name,
               score_numeric, score_text, credits, category,
               inclusion_status, inclusion_source, source
        FROM courses
        ORDER BY term_code, name, id
      `)
      .all();

    return rows.map((row) => {
      const parsed = courseRowSchema.safeParse(row);
      if (!parsed.success) {
        throw new DataIntegrityError("课程数据库记录不符合领域结构", { cause: parsed.error });
      }
      return {
        id: parsed.data.id,
        externalId: parsed.data.external_id,
        courseCode: parsed.data.course_code,
        name: parsed.data.name,
        termCode: parsed.data.term_code,
        termName: parsed.data.term_name,
        scoreNumeric: parsed.data.score_numeric,
        scoreText: parsed.data.score_text,
        credits: parsed.data.credits,
        category: parsed.data.category,
        inclusionStatus: parsed.data.inclusion_status,
        inclusionSource: parsed.data.inclusion_source,
        source: parsed.data.source,
      };
    });
  }

  upsertMany(courses: readonly Course[]): { readonly inserted: number; readonly updated: number } {
    const exists = this.database.prepare("SELECT 1 AS found FROM courses WHERE dedupe_key = ?");
    const statement = this.database.prepare(`
      INSERT INTO courses (
        id, external_id, dedupe_key, course_code, name, term_code, term_name,
        score_numeric, score_text, credits, category,
        inclusion_status, inclusion_source, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(dedupe_key) DO UPDATE SET
        external_id = COALESCE(excluded.external_id, courses.external_id),
        course_code = COALESCE(excluded.course_code, courses.course_code),
        name = excluded.name,
        term_name = excluded.term_name,
        score_numeric = excluded.score_numeric,
        score_text = excluded.score_text,
        category = COALESCE(excluded.category, courses.category),
        inclusion_status = CASE
          WHEN courses.inclusion_source = 'manual' THEN courses.inclusion_status
          WHEN excluded.inclusion_status = 'pending' AND courses.inclusion_status != 'pending'
            THEN courses.inclusion_status
          ELSE excluded.inclusion_status
        END,
        inclusion_source = CASE
          WHEN courses.inclusion_source = 'manual' THEN courses.inclusion_source
          WHEN excluded.inclusion_status = 'pending' AND courses.inclusion_status != 'pending'
            THEN courses.inclusion_source
          ELSE excluded.inclusion_source
        END,
        source = excluded.source,
        updated_at = CURRENT_TIMESTAMP
    `);

    this.database.exec("BEGIN IMMEDIATE");
    let inserted = 0;
    let updated = 0;
    try {
      for (const course of courses) {
        if (exists.get(courseDedupeKey(course)) === undefined) inserted += 1;
        else updated += 1;
        statement.run(
          course.id,
          course.externalId,
          courseDedupeKey(course),
          course.courseCode,
          course.name,
          course.termCode,
          course.termName,
          course.scoreNumeric,
          course.scoreText,
          course.credits,
          course.category,
          course.inclusionStatus,
          course.inclusionSource,
          course.source,
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return { inserted, updated };
  }

  replaceAuthoritativeHistory(courses: readonly Course[]): { readonly inserted: number; readonly updated: number } {
    const previousIds = new Set(
      this.list()
        .filter((course) => course.source === "jwgl" && course.externalId !== null)
        .map((course) => course.externalId as string),
    );
    const externalIds = new Set<string>();
    const dedupeKeys = new Set<string>();
    for (const course of courses) {
      if (course.source !== "jwgl" || course.externalId === null) {
        throw new DataIntegrityError(`正式成绩 ${course.name} 缺少教务来源或外部 ID`);
      }
      const key = courseDedupeKey(course);
      if (externalIds.has(course.externalId) || dedupeKeys.has(key)) {
        throw new DataIntegrityError(`正式成绩重复：${course.termCode} ${course.name}`);
      }
      externalIds.add(course.externalId);
      dedupeKeys.add(key);
    }

    const removeConflict = this.database.prepare("DELETE FROM courses WHERE dedupe_key = ?");
    const insert = this.database.prepare(`
      INSERT INTO courses (
        id, external_id, dedupe_key, course_code, name, term_code, term_name,
        score_numeric, score_text, credits, category,
        inclusion_status, inclusion_source, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.exec("DELETE FROM courses WHERE source IN ('numbers', 'jwgl')");
      for (const course of courses) {
        const key = courseDedupeKey(course);
        removeConflict.run(key);
        insert.run(
          course.id,
          course.externalId,
          key,
          course.courseCode,
          course.name,
          course.termCode,
          course.termName,
          course.scoreNumeric,
          course.scoreText,
          course.credits,
          course.category,
          course.inclusionStatus,
          course.inclusionSource,
          course.source,
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }

    const updated = courses.filter((course) => previousIds.has(course.externalId as string)).length;
    return { inserted: courses.length - updated, updated };
  }

  normalizeInclusionRules(): number {
    const courses = this.list().filter((course) => course.source === "jwgl");
    const update = this.database.prepare(`
      UPDATE courses
      SET inclusion_status = ?, inclusion_source = 'rule', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    let changed = 0;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const course of courses) {
        const expected = inclusionStatusForCategory(course.category);
        if (expected === "pending" && course.inclusionSource === "manual") continue;
        if (course.inclusionStatus === expected && course.inclusionSource === "rule") continue;
        changed += Number(update.run(expected, course.id).changes);
      }
      this.database.exec("COMMIT");
      return changed;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  setInclusion(id: string, inclusionStatus: InclusionStatus): void {
    const row = this.database.prepare("SELECT category FROM courses WHERE id = ?").get(id);
    const course = z.object({ category: z.string().nullable() }).safeParse(row);
    if (!course.success) {
      throw new DataIntegrityError(`找不到课程 ${id}`, { cause: course.error });
    }
    if (!isInclusionEditable(course.data.category)) {
      throw new InvalidCourseError(id, "计入状态由课程类别固定");
    }

    const result = this.database
      .prepare(`
        UPDATE courses
        SET inclusion_status = ?, inclusion_source = 'manual', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `)
      .run(inclusionStatus, id);

    if (result.changes !== 1) {
      throw new DataIntegrityError(`找不到课程 ${id}`);
    }
  }
}
