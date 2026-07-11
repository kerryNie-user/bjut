import assert from "node:assert/strict";
import test from "node:test";

import { createLaunchAgentPlist } from "./install-launch-agent.mjs";

test("launch agent starts the built server without credentials", () => {
  const plist = createLaunchAgentPlist("/usr/local/bin/node", "/tmp/grade-archive");

  assert.match(plist, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plist, /<string>\/tmp\/grade-archive\/dist-server\/server\/index\.js<\/string>/);
  assert.match(plist, /<key>WorkingDirectory<\/key>\s*<string>\/tmp\/grade-archive<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.doesNotMatch(plist, /password|secret|Cookie/i);
});
