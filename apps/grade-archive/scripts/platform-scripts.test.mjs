import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { cleanServerOutput } from "./build-server.mjs";
import { createServerEnvironment } from "./start-server.mjs";

test("server output cleanup uses Node filesystem APIs", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-build-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, "dist-server");
  await mkdir(output);
  await writeFile(join(output, "stale.js"), "stale");

  cleanServerOutput(root);

  assert.equal(existsSync(output), false);
});

test("production startup enables static files without discarding caller configuration", () => {
  const environment = createServerEnvironment({
    GRADE_ARCHIVE_DATABASE: "C:\\Data\\grades.sqlite",
    GRADE_ARCHIVE_PORT: "4319",
  });

  assert.deepEqual(environment, {
    GRADE_ARCHIVE_DATABASE: "C:\\Data\\grades.sqlite",
    GRADE_ARCHIVE_PORT: "4319",
    GRADE_ARCHIVE_SERVE_STATIC: "1",
  });
});

test("package and browser-test commands avoid Unix-only shell syntax", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const playwrightConfig = await readFile(new URL("../playwright.config.ts", import.meta.url), "utf8");

  assert.equal(packageJson.scripts["check:ui"], "node scripts/check-ui.mjs");
  assert.match(packageJson.scripts.typecheck, /^pnpm check:ui && tsc /);
  assert.equal(packageJson.scripts.build, "pnpm check:ui && vite build && node scripts/build-server.mjs");
  assert.equal(packageJson.scripts.start, "node scripts/start-server.mjs");
  assert.doesNotMatch(playwrightConfig, /\brm\s+-|GRADE_ARCHIVE_[A-Z_]+=/);
});
