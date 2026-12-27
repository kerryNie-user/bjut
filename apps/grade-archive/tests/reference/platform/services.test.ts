import { describe, expect, it } from "vitest";

import { createPlatformServices } from "./services.js";

describe("createPlatformServices", () => {
  it("uses the Windows credential, network, and local-domain implementations", () => {
    const services = createPlatformServices("win32");

    expect(services.credentials.constructor.name).toBe("WindowsCredentialStore");
    expect(services.network.constructor.name).toBe("CliNetworkService");
    expect(services.localDomain.constructor.name).toBe("WindowsLocalDomainService");
  });

  it("keeps history available without pretending Linux integrations exist", async () => {
    const services = createPlatformServices("linux");

    await expect(services.credentials.has("student")).resolves.toBe(false);
    await expect(services.credentials.save("student", "secret")).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    await expect(services.credentials.read("student")).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    await expect(services.credentials.delete("student")).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    await expect(services.network.status()).resolves.toEqual({
      configured: false,
      state: "unknown",
      environment: "unknown",
      ssid: null,
    });
    await expect(services.network.login()).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    await expect(services.localDomain.applyAndRestart("bjut.com")).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
  });

  it("keeps the existing macOS implementations", () => {
    const services = createPlatformServices("darwin");

    expect(services.credentials.constructor.name).toBe("KeychainCredentialStore");
    expect(services.network.constructor.name).toBe("CliNetworkService");
    expect(services.localDomain.constructor.name).toBe("LocalDomainService");
  });
});
