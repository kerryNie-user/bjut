import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { countsTowardFinalWeighted } from "../../domain/course-inclusion.js";
import { calculateGradeSummary, calculateSemesterSummaries } from "../../domain/grade-summary.js";
import { RequestRejectedError } from "../../domain/errors.js";
import type { CourseRepository } from "../db/course-repository.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import { assertLocalMutation } from "./mutation-guard.js";

interface GradeRouteServices {
  readonly courses: CourseRepository;
  readonly settings: SettingsRepository;
  readonly csrfToken: string;
}

const inclusionBodySchema = z.object({
  inclusionStatus: z.enum(["included", "excluded", "pending"]),
});

function escapeCsv(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function visibleCourses(services: GradeRouteServices) {
  const courses = services.courses.list();
  return services.settings.getBoolean("weighted_only", false)
    ? courses.filter(countsTowardFinalWeighted)
    : courses;
}

export function registerGradeRoutes(app: FastifyInstance, services: GradeRouteServices): void {
  app.get("/api/session", async () => ({ csrfToken: services.csrfToken }));

  app.get("/api/dashboard", async () => {
    const weightedOnly = services.settings.getBoolean("weighted_only", false);
    const allCourses = services.courses.list();
    const courses = weightedOnly ? allCourses.filter(countsTowardFinalWeighted) : allCourses;
    const scope = weightedOnly ? "included" : "all-completed";
    const summary = calculateGradeSummary(courses, scope);
    return {
      weightedOnly,
      ...summary,
      completedCourseCount: courses.filter((course) => course.scoreNumeric !== null).length,
      totalCourseCount: courses.length,
      semesters: calculateSemesterSummaries(courses, scope),
      recentCourses: courses.filter((course) => course.scoreNumeric !== null).toReversed().slice(0, 5),
    };
  });

  app.get("/api/courses", async () => visibleCourses(services));

  app.patch<{ Params: { id: string } }>(
    "/api/courses/:id/inclusion",
    async (request, reply) => {
      assertLocalMutation(request, services.csrfToken);
      const parsed = inclusionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "请求无效");
      }
      services.courses.setInclusion(request.params.id, parsed.data.inclusionStatus);
      return reply.status(204).send();
    },
  );

  app.get("/api/export/courses.csv", async (_request, reply) => {
    const header = ["学期", "课程代码", "课程", "成绩", "学分", "计入状态"];
    const rows = services.courses.list().map((course) => [
      course.termName,
      course.courseCode,
      course.name,
      course.scoreNumeric,
      course.credits,
      course.inclusionStatus,
    ]);
    const csv = [header, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\n");
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", 'attachment; filename="grade-history.csv"')
      .send(`\uFEFF${csv}`);
  });

  app.get("/api/export/backup.json", async (_request, reply) =>
    reply
      .header("content-disposition", 'attachment; filename="grade-archive-backup.json"')
      .send({
        exportedAt: new Date().toISOString(),
        courses: services.courses.list(),
      }),
  );
}
