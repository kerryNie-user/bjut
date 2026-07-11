import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import Fastify from "fastify";

import { registerErrorHandler } from "./api/error-handler.js";
import { registerGradeRoutes } from "./api/grades.js";
import { CourseRepository } from "./db/course-repository.js";
import { createDatabase } from "./db/database.js";
import { RankRepository } from "./db/rank-repository.js";
import { seedNumbersData } from "./import/seed-database.js";

interface BuildServerOptions {
  readonly database?: DatabaseSync;
  readonly databasePath?: string;
  readonly logger?: boolean;
}

export function buildServer(options: BuildServerOptions = {}) {
  const database = options.database ?? createDatabase(options.databasePath);
  const courses = new CourseRepository(database);
  const ranks = new RankRepository(database);
  seedNumbersData(courses, ranks);

  const app = Fastify({ logger: options.logger ?? true });
  registerErrorHandler(app);
  app.get("/api/health", async () => ({ status: "ok" as const }));
  registerGradeRoutes(app, {
    courses,
    ranks,
    csrfToken: randomBytes(32).toString("hex"),
  });
  app.addHook("onClose", async () => database.close());
  return app;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  const app = buildServer();
  await app.listen({ host: "127.0.0.1", port: 4319 });
}
