import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { buildServer } from "./index.js";
import { createDatabase } from "./db/database.js";
import { SettingsRepository } from "./db/settings-repository.js";

describe("local server", () => {
  it("binds network processes to the current settings account, including an explicitly empty selection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bjut-account-bridge-"));
    const script = join(directory, "api.mjs");
    await writeFile(script, `const selected = process.env.BJUT_NETWORK_USERNAME;
process.stdout.write(JSON.stringify({ configured: Boolean(selected), state: 'unknown', environment: 'unknown', ssid: selected || null }) + '\\n');`);
    vi.stubEnv("BJUT_NETWORK_API_PATH", script);
    vi.stubEnv("BJUT_NODE_PATH", process.execPath);
    vi.stubEnv("BJUT_NETWORK_USERNAME", "legacy-fixture");
    const database = createDatabase(":memory:");
    const settings = new SettingsRepository(database);
    settings.set("username", "first-fixture");
    const app = buildServer({ database, logger: false, platform: "darwin" });
    try {
      for (const selected of ["first-fixture", "replacement-fixture", ""]) {
        settings.set("username", selected);
        await app.inject({ method: "GET", url: "/api/network?refresh=1" });
        await vi.waitFor(async () => {
          const response = await app.inject({ method: "GET", url: "/api/network" });
          expect(response.json()).toMatchObject({ configured: Boolean(selected), ssid: selected || null, checking: false });
        });
      }
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports its health", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });
});
