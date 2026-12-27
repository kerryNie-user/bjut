import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RequestRejectedError } from "../../../src/domain/errors.js";
import { termCodeSchema } from "../../../src/domain/timetable.js";
import type { ExamService } from "../exams/service.js";

const examQuery = z.object({ term: termCodeSchema.optional() }).strict();

function queryTerm(query: unknown) {
  const parsed = examQuery.safeParse(query);
  if (!parsed.success) throw new RequestRejectedError("INVALID_REQUEST", "考试安排查询参数无效");
  return parsed.data.term;
}

export function registerExamRoutes(app: FastifyInstance, service: ExamService): void {
  app.get("/api/exams", async request => service.view(queryTerm(request.query)));
  app.post("/api/exams/sync", async request => service.sync(queryTerm(request.query)));
}
