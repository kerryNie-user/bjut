import { describe, expect, it } from "vitest";

import { CliNetworkService, resolveNodePath } from "./network-service.js";

describe("CliNetworkService", () => {
  it("uses the stable Node path supplied by the service launcher", () => {
    expect(resolveNodePath({ BJUT_NODE_PATH: "/opt/homebrew/bin/node" }, "/opt/homebrew/Cellar/node/26.7.0/bin/node"))
      .toBe("/opt/homebrew/bin/node");
  });

  it("preserves the current Wi-Fi name returned by the network process", async () => {
    const service = new CliNetworkService(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" }),
      stderr: "",
    }));

    await expect(service.status()).resolves.toEqual({
      configured: true,
      state: "online",
      environment: "dorm",
      ssid: "bjut-sushe-5G-pFp4",
    });
  });
});
