import { createHash } from "node:crypto";
import { trialDraftSchema } from "../../../src/domain/grade-trial.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { countsTowardFinalWeighted } from "../../../src/domain/course-inclusion.js";
import { calculateGradeSummary, calculateSemesterSummaries } from "../../../src/domain/grade-summary.js";
import { RequestRejectedError } from "../../../src/domain/errors.js";
import type { CourseRepository } from "../db/course-repository.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import { readRankings } from "../db/ranking-history.js";

interface GradeRouteServices {
  readonly courses: CourseRepository;
  readonly settings: SettingsRepository;
  readonly csrfToken: string;
}

const inclusionBodySchema = z.object({
  inclusionStatus: z.enum(["included", "excluded", "pending"]),
});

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
      rankings: readRankings(services.settings, services.settings.get("username") ?? ""),
      recentCourses: courses.filter((course) => course.scoreNumeric !== null).toReversed().slice(0, 5),
    };
  });

  app.get("/api/courses", async () => visibleCourses(services));

  const trialOwner = () => createHash("sha256").update(services.settings.get("username") ?? "").digest("hex");
  app.get("/api/grade-trial", async (_request, reply) => {
    const owner = trialOwner();
    const saved = services.settings.get("grade_trial:" + owner);
    const weightedOnly = services.settings.getBoolean("weighted_only", false);
    const courses = services.courses.list().filter(course =>
      course.scoreText?.trim() !== "通过" && (!weightedOnly || course.inclusionStatus === "included"));
    return reply.header("cache-control", "no-store").send({
      owner, courses, draft: saved ? trialDraftSchema.parse(JSON.parse(saved)) : { plans: [], scores: {} },
    });
  });

  app.put("/api/grade-trial", async (request, reply) => {
    const parsed = z.object({ owner: z.literal(trialOwner()), draft: trialDraftSchema }).safeParse(request.body);
    if (!parsed.success) throw new RequestRejectedError("INVALID_REQUEST", "请检查测试成绩或刷新页面");
    services.settings.set("grade_trial:" + parsed.data.owner, JSON.stringify(parsed.data.draft));
    return reply.status(204).send();
  });

  app.patch<{ Params: { id: string } }>(
    "/api/courses/:id/inclusion",
    async (request, reply) => {
      const parsed = inclusionBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "请求无效");
      }
      services.courses.setInclusion(request.params.id, parsed.data.inclusionStatus);
      return reply.status(204).send();
    },
  );
}
