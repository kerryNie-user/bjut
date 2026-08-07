import { describe, expect, it } from "vitest";

import { LocalDomainService, createRestartCommand } from "./service.js";

describe("LocalDomainService", () => {
  it("allows the browser five seconds to switch domains before restart", () => {
    expect(createRestartCommand("gui/501/cn.local.grade-archive")).toBe(
      "/bin/sleep 5; exec /bin/launchctl kickstart -k 'gui/501/cn.local.grade-archive'",
    );
  });
  it("applies the domain before queuing an independent user service restart", async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const restarts: string[] = [];
    const service = new LocalDomainService({
      uid: 501,
      runCommand: (file, args) => calls.push({ file, args }),
      queueRestart: (target) => { restarts.push(target); },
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
    expect(restarts).toEqual(["gui/501/cn.local.grade-archive"]);
  });

  it("does not apply a domain or schedule a restart when the user service is not installed", async () => {
    let scheduled = false;
    const service = new LocalDomainService({
      uid: 501,
      runCommand: () => { throw new Error("service unavailable"); },
      queueRestart: () => { scheduled = true; },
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
      queueRestart: () => { scheduled = true; },
    });

    await expect(service.applyAndRestart("bjut.com")).rejects.toThrow("helper unavailable");
    expect(scheduled).toBe(false);
  });

  it("rejects concurrent restart requests", async () => {
    let queued = 0;
    const service = new LocalDomainService({
      uid: 501,
      runCommand: () => {},
      queueRestart: () => { queued += 1; },
    });

    await service.applyAndRestart("bjut.com");
    await expect(service.applyAndRestart("bjut.com")).rejects.toMatchObject({ code: "SERVICE_RESTART_PENDING" });
    expect(queued).toBe(1);
  });
});
