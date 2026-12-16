import { defineConfig } from "@playwright/test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 4320;
const databasePath = join(tmpdir(), "grade-archive-e2e.sqlite");
rmSync(databasePath, { force: true });

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
    viewport: { width: 1280, height: 720 },
  },
  webServer: {
    command: "pnpm build && pnpm start",
    env: {
      GRADE_ARCHIVE_DATABASE: databasePath,
      GRADE_ARCHIVE_PORT: String(port),
      GRADE_ARCHIVE_SERVE_STATIC: "1",
    },
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
