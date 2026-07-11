import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:4319",
    viewport: { width: 1280, height: 720 },
  },
  webServer: {
    command: "pnpm start",
    url: "http://127.0.0.1:4319/api/health",
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
