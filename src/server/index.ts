import { pathToFileURL } from "node:url";

import Fastify from "fastify";

export function buildServer() {
  const app = Fastify({ logger: true });
  app.get("/api/health", async () => ({ status: "ok" as const }));
  return app;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  const app = buildServer();
  await app.listen({ host: "127.0.0.1", port: 4319 });
}
