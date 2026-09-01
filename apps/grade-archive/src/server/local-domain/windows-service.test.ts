import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WindowsLocalDomainService } from "./windows-service.js";

describe("WindowsLocalDomainService", () => {
  it("stores the active domain and queues a hidden service restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "grade-windows-domain-"));
    const hostsPath = join(root, "hosts");
    const domainPath = join(root, "data", "domain");
    writeFileSync(hostsPath, "127.0.0.1 localhost\r\n127.0.0.1 bjut.com www.bjut.com\r\n", "utf8");
    let restarts = 0;
    const service = new WindowsLocalDomainService({
      hostsPath,
      domainPath,
      queueRestart: () => { restarts += 1; },
    });

    await service.applyAndRestart("BJUT.COM");

    expect(readFileSync(domainPath, "utf8")).toBe("bjut.com\n");
    expect(restarts).toBe(1);
  });

  it("rejects a domain that is not mapped to localhost", async () => {
    const root = await mkdtemp(join(tmpdir(), "grade-windows-domain-"));
    const hostsPath = join(root, "hosts");
    writeFileSync(hostsPath, "127.0.0.1 localhost\r\n", "utf8");
    const service = new WindowsLocalDomainService({
      hostsPath,
      domainPath: join(root, "domain"),
      queueRestart: () => { throw new Error("must not restart"); },
    });

    await expect(service.applyAndRestart("bjut.com")).rejects.toMatchObject({
      code: "PRIVILEGE_HELPER_UNAVAILABLE",
    });
  });
});
