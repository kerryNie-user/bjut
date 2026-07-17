import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = 4320;
const databasePath = join(tmpdir(), "grade-archive-e2e.sqlite");

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1280, height: 720 },
  },
  webServer: {
    command: `pnpm build && rm -f "${databasePath}" && GRADE_ARCHIVE_DATABASE="${databasePath}" GRADE_ARCHIVE_PORT=${port} pnpm start`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
