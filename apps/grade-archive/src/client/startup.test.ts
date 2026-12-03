import { beforeEach, expect, it, vi } from "vitest";

import { getNetworkStatus, getSyncRuns, loginNetwork, startSync } from "./api";
import { resetAutomaticAcademicSync } from "./academic-sync-policy";
import { runStartupCheck } from "./startup";

vi.mock("./api", () => ({
  startSync: vi.fn(),
  getSyncRuns: vi.fn(),
  getNetworkStatus: vi.fn(),
  loginNetwork: vi.fn(),
}));

beforeEach(() => { vi.clearAllMocks(); resetAutomaticAcademicSync(); vi.mocked(getSyncRuns).mockResolvedValue([]); });

it("starts synchronization once without network diagnostics or login", async () => {
  const sync = vi.fn(async () => ({ fetchedCount: 42 }));

  await expect(runStartupCheck({ startSync: sync, getSyncRuns: async () => [] })).resolves.toEqual({ fetchedCount: 42 });

  expect(sync).toHaveBeenCalledTimes(1);
  expect(getNetworkStatus).not.toHaveBeenCalled();
  expect(loginNetwork).not.toHaveBeenCalled();
});

it.each(["AUTHENTICATION_FAILED", "REMOTE_REQUEST_FAILED", "SETUP_REQUIRED"])(
  "preserves %s without retrying or triggering privileged network login",
  async (code) => {
    const error = Object.assign(new Error("同步失败"), { code });
    vi.mocked(startSync).mockRejectedValueOnce(error);

    await expect(runStartupCheck()).rejects.toBe(error);

    expect(startSync).toHaveBeenCalledTimes(1);
    expect(getNetworkStatus).not.toHaveBeenCalled();
    expect(loginNetwork).not.toHaveBeenCalled();
  },
);

it("does not repeat an automatic sync after a page reload or recent server attempt", async () => {
  const sync = vi.fn(async () => ({ fetchedCount: 42 }));
  const dependencies = { startSync: sync, getSyncRuns: async () => [] };
  await runStartupCheck(dependencies);
  await runStartupCheck(dependencies);
  expect(sync).toHaveBeenCalledOnce();
  resetAutomaticAcademicSync();
  vi.mocked(getSyncRuns).mockResolvedValue([{ status: "failed", startedAt: new Date().toISOString(), finishedAt: null, errorCode: "REMOTE_REQUEST_FAILED" } as never]);
  expect(await runStartupCheck()).toBeNull();
  expect(startSync).not.toHaveBeenCalled();
});

it("does not automatically resubmit rejected credentials or a locked account", async () => {
  vi.mocked(getSyncRuns).mockResolvedValue([{ status: "failed", startedAt: "2020-01-01 00:00:00", finishedAt: "2020-01-01 00:00:01", errorCode: "AUTHENTICATION_FAILED" } as never]);
  expect(await runStartupCheck()).toBeNull();
  expect(startSync).not.toHaveBeenCalled();
});
