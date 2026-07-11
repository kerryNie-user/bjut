import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import Fastify from "fastify";
import multipart from "@fastify/multipart";

import { registerErrorHandler } from "./api/error-handler.js";
import { registerGradeRoutes } from "./api/grades.js";
import { registerImportRoute } from "./api/import.js";
import { registerSettingsRoutes } from "./api/settings.js";
import { registerSyncRoutes } from "./api/sync.js";
import type { CredentialStore } from "./credentials/keychain.js";
import { KeychainCredentialStore } from "./credentials/keychain.js";
import { CourseRepository } from "./db/course-repository.js";
import { createDatabase } from "./db/database.js";
import { RankRepository } from "./db/rank-repository.js";
import { SettingsRepository } from "./db/settings-repository.js";
import { SyncRepository } from "./db/sync-repository.js";
import { seedNumbersData } from "./import/seed-database.js";
import { ZhengfangClient } from "./jwgl/client.js";
import type { GradeSyncAdapter } from "./sync/sync-service.js";
import { SyncService } from "./sync/sync-service.js";

interface BuildServerOptions {
  readonly database?: DatabaseSync;
  readonly databasePath?: string;
  readonly logger?: boolean;
  readonly credentialStore?: CredentialStore;
  readonly gradeSyncAdapter?: GradeSyncAdapter;
}

export function buildServer(options: BuildServerOptions = {}) {
  const database = options.database ?? createDatabase(options.databasePath);
  const courses = new CourseRepository(database);
  const ranks = new RankRepository(database);
  const settings = new SettingsRepository(database);
  const syncRuns = new SyncRepository(database);
  const credentials = options.credentialStore ?? new KeychainCredentialStore();
  const gradeSyncAdapter = options.gradeSyncAdapter ?? new ZhengfangClient();
  seedNumbersData(courses, ranks);

  const app = Fastify({ logger: options.logger ?? true });
  void app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  registerErrorHandler(app);
  app.get("/api/health", async () => ({ status: "ok" as const }));
  const csrfToken = randomBytes(32).toString("hex");
  registerGradeRoutes(app, {
    courses,
    ranks,
    csrfToken,
  });
  registerSettingsRoutes(app, { settings, credentials, csrfToken });
  registerImportRoute(app, courses, csrfToken);
  registerSyncRoutes(
    app,
    syncRuns,
    new SyncService(courses, syncRuns, settings, credentials, gradeSyncAdapter),
    csrfToken,
  );
  app.addHook("onClose", async () => database.close());
  return app;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  const app = buildServer();
  await app.listen({ host: "127.0.0.1", port: 4319 });
}
