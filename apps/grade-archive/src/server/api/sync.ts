import type { FastifyInstance } from "fastify";

import type { SyncRepository } from "../db/sync-repository.js";
import type { SyncService } from "../sync/sync-service.js";
import { assertLocalMutation } from "./mutation-guard.js";

export function registerSyncRoutes(
  app: FastifyInstance,
  syncRuns: SyncRepository,
  syncService: SyncService,
  csrfToken: string,
): void {
  app.get("/api/sync-runs", async () => syncRuns.list());
  app.post("/api/sync", async (request) => {
    assertLocalMutation(request, csrfToken);
    return syncService.run();
  });
}
