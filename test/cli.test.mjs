import assert from "node:assert/strict";
import { test } from "node:test";

import { parseArgs } from "../src/cli.mjs";

test("parses supported commands and noninteractive login", () => {
  assert.deepEqual(parseArgs(["login", "--non-interactive"]), {
    command: "login",
    nonInteractive: true,
  });
  assert.deepEqual(parseArgs(["status"]), { command: "status", nonInteractive: false });
  assert.throws(() => parseArgs(["status", "--non-interactive"]), /参数/);
});
