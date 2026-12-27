import assert from "node:assert/strict";
import test from "node:test";

import { disableWindowsAgent } from "../../../packages/network/src/agent.mjs";
import { installAllAgents } from "./install-all-agents.mjs";

test("the unified installer runs only the native service installer", () => {
  const calls = [];
  installAllAgents({ nodePath: "/signed/node", run: (_command, args) => calls.push(args) });
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /install-launch-agent\.mjs$/);
  assert.ok(!calls.some((args) => args.includes("install-agent")));
});

test("Windows retires the previous login job without installing a second one", () => {
  const calls = [];
  disableWindowsAgent({ run: (file, args) => calls.push([file, args]) });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "reg.exe");
  assert.equal(calls[0][1][0], "DELETE");
  assert.ok(calls[0][1].includes("BJUTNetworkAutoLogin"));
  assert.equal(calls[1][0], "powershell.exe");
  assert.match(calls[1][1].at(-1), /start-bjut-network\.cmd/);
});
