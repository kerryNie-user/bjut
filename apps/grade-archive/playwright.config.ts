import { defineConfig } from "@playwright/test";

const port = 4320;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    ...(process.env.PLAYWRIGHT_CHANNEL ? {
      channel: process.env.PLAYWRIGHT_CHANNEL,
      launchOptions: { args: ["--disable-crashpad-for-testing"] },
    } : {}),
    viewport: { width: 1280, height: 720 },
  },
  webServer: {
    command: process.env.BJUT_PREBUILT === "1" ? "node tests/native-site.mjs" : "pnpm build && node tests/native-site.mjs",
    env: { GRADE_ARCHIVE_PORT: String(port) },
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
