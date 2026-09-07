import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseDefaultInterface,
  parseIpconfigValue,
  resolveMacCampusRoute,
} from "../src/physical-campus.mjs";

test("parses the physical interface and DHCP values used behind a TUN route", () => {
  assert.equal(parseDefaultInterface("gateway: 10.24.63.254\ninterface: en0\n"), "en0");
  assert.equal(parseIpconfigValue("10.24.46.119\n"), "10.24.46.119");
  assert.equal(parseIpconfigValue(""), null);
});

test("resolves the campus portal through the physical Wi-Fi DHCP DNS", async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "/sbin/route") return { code: 0, stdout: "interface: en0\n", stderr: "" };
    if (args[0] === "getifaddr") return { code: 0, stdout: "10.24.46.119\n", stderr: "" };
    return { code: 0, stdout: "10.21.200.28\n", stderr: "" };
  };
  const resolver = {
    setServers: (servers) => calls.push(["dns", ...servers]),
    setLocalAddress: (address) => calls.push(["bind", address]),
    resolve4: async (hostname) => {
      calls.push(["resolve", hostname]);
      return ["10.21.251.3"];
    },
  };

  assert.deepEqual(await resolveMacCampusRoute({ run, resolver }), {
    localAddress: "10.24.46.119",
    portalAddress: "10.21.251.3",
  });
  assert.deepEqual(calls.slice(-3), [
    ["dns", "10.21.200.28"],
    ["bind", "10.24.46.119"],
    ["resolve", "wlgn.bjut.edu.cn"],
  ]);
});
