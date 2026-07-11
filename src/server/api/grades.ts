import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { calculateGradeSummary, calculateSemesterSummaries } from "../../domain/grade-summary.js";
import { RequestRejectedError } from "../../domain/errors.js";
import type { CourseRepository } from "../db/course-repository.js";
import type { RankRepository } from "../db/rank-repository.js";

interface GradeRouteServices {
  readonly courses: CourseRepository;
  readonly ranks: RankRepository;
  readonly csrfToken: string;
}

const allowedOrigins = new Set([
  "http://127.0.0.1:4318",
  "http://localhost:4318",
  "http://127.0.0.1:4319",
  "http://localhost:4319",
]);

const inclusionBodySchema = z.object({
  inclusionStatus: z.enum(["included", "excluded", "pending"]),
});

function assertLocalMutation(request: FastifyRequest, csrfToken: string): void {
  const origin = request.headers.origin;
  if (origin === undefined || !allowedOrigins.has(origin)) {
    throw new RequestRejectedError("FORBIDDEN_ORIGIN", `不允许的请求来源：${origin ?? "缺失"}`);
  }
  if (request.headers["x-csrf-token"] !== csrfToken) {
    throw new RequestRejectedError("INVALID_CSRF", "CSRF 令牌无效");
  }
}

function escapeCsv(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function registerGradeRoutes(app: FastifyInstance, services: GradeRouteServices): void {
  app.get("/api/session", async () => ({ csrfToken: services.csrfToken }));

  app.get("/api/dashboard", async () => {
    const courses = services.courses.list();
    const summary = calculateGradeSummary(courses);
    return {
      ...summary,
      completedCourseCount: courses.filter((course) => course.scoreNumeric !== null).length,
      totalCourseCount: courses.length,
      latestRank: services.ranks.latest(),
      semesters: calculateSemesterSummaries(courses),
      recentCourses: courses.filter((course) => course.scoreNumeric !== null).toReversed().slice(0, 5),
    };
  });

  app.get("/api/courses", async () => services.courses.list());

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
    const header = ["学期", "课程代码", "课程", "成绩", "学分", "计入状态", "来源"];
    const rows = services.courses.list().map((course) => [
      course.termName,
      course.courseCode,
      course.name,
      course.scoreNumeric,
      course.credits,
      course.inclusionStatus,
      course.source,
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
        ranks: services.ranks.list(),
      }),
  );
}
