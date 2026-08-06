import { describe, expect, it } from "vitest";

import { LocalDomainService } from "./service.js";

describe("LocalDomainService", () => {
  it("applies the domain before scheduling the user service restart", async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    let restart: (() => void) | undefined;
    const service = new LocalDomainService({
      uid: 501,
      runCommand: (file, args) => calls.push({ file, args }),
      schedule: (callback) => { restart = callback; },
    });

    await service.applyAndRestart("BJUT.COM");

    expect(calls).toEqual([
      {
        file: "/bin/launchctl",
        args: ["print", "gui/501/cn.local.grade-archive"],
      },
      {
        file: "/usr/bin/sudo",
        args: ["-n", "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain", "apply", "bjut.com"],
      },
    ]);
    expect(restart).toBeDefined();
    restart?.();
    expect(calls[2]).toEqual({
      file: "/bin/launchctl",
      args: ["kickstart", "-k", "gui/501/cn.local.grade-archive"],
    });
  });

  it("does not apply a domain or schedule a restart when the user service is not installed", async () => {
    let scheduled = false;
    const service = new LocalDomainService({
      uid: 501,
      runCommand: () => { throw new Error("service unavailable"); },
      schedule: () => { scheduled = true; },
    });

    await expect(service.applyAndRestart("bjut.com")).rejects.toThrow("service unavailable");
    expect(scheduled).toBe(false);
  });

  it("does not schedule a restart when applying the hosts entry fails", async () => {
    let callCount = 0;
    let scheduled = false;
    const service = new LocalDomainService({
      uid: 501,
      runCommand: () => {
        callCount += 1;
        if (callCount === 2) throw new Error("helper unavailable");
      },
      schedule: () => { scheduled = true; },
    });

    await expect(service.applyAndRestart("bjut.com")).rejects.toThrow("helper unavailable");
    expect(scheduled).toBe(false);
  });
});
