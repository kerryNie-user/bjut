import type { FastifyInstance } from "fastify";

import { ImportFileError } from "../../domain/errors.js";
import type { CourseRepository } from "../db/course-repository.js";
import { parseTabularFile } from "../import/tabular-import.js";
import { assertLocalMutation } from "./mutation-guard.js";

export function registerImportRoute(
  app: FastifyInstance,
  courses: CourseRepository,
  csrfToken: string,
): void {
  app.post("/api/import", async (request) => {
    assertLocalMutation(request, csrfToken);
    const file = await request.file();
    if (file === undefined) throw new ImportFileError("请求中没有文件");
    const imported = parseTabularFile(await file.toBuffer(), file.filename);
    courses.upsertMany(imported);
    return { importedCount: imported.length };
  });
}
