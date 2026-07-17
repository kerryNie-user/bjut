import { describe, expect, it } from "vitest";

import { CliNetworkService } from "./network-service.js";

describe("CliNetworkService", () => {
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
