import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { StateStore } from "../src/state.mjs";

test("persists only non-secret logout context with owner-only permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "bjut-state-"));
  const path = join(root, "support", "state.json");
  const store = new StateStore(path);
  await store.save({ environment: "dorm", context: { clientIp: "10.0.0.2" } });
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  const content = await readFile(path, "utf8");
  assert.doesNotMatch(content, /username|password|secret/);
  assert.deepEqual(await store.load(), {
    environment: "dorm",
    context: { clientIp: "10.0.0.2" },
  });
});
