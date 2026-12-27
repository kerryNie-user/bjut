import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { termCodeSchema } from "../../../src/domain/timetable.js";
import { RequestRejectedError } from "../../../src/domain/errors.js";
import type { TimetableRepository } from "../timetable/repository.js";
import type { TimetableService } from "../timetable/service.js";

export function registerTimetableRoutes(
  app: FastifyInstance,
  repository: TimetableRepository,
  service: TimetableService,
): void {
  app.get("/api/timetable", async (request) => {
    const query = z
      .object({
        term: termCodeSchema.optional(),
      })
      .strict()
      .safeParse(request.query);
    if (!query.success)
      throw new RequestRejectedError("INVALID_REQUEST", "课表查询参数无效");
    return repository.view(query.data.term);
  });
  app.post("/api/timetable/sync", async (request) => {
    const query = z
      .object({ term: termCodeSchema.optional() })
      .safeParse(request.query);
    if (!query.success)
      throw new RequestRejectedError("INVALID_REQUEST", "课表同步参数无效");
    return service.sync(query.data.term);
  });
}
