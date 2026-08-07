import type { FastifyInstance } from "fastify";

import type { SyncRepository } from "../db/sync-repository.js";
import type { SyncService } from "../sync/sync-service.js";

export function registerSyncRoutes(
  app: FastifyInstance,
  syncRuns: SyncRepository,
  syncService: SyncService,
): void {
  app.get("/api/sync-runs", async () => syncRuns.list());
  app.post("/api/sync", async (request) => {
    return syncService.run();
  });
}
