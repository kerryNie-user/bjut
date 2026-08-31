import { describe, expect, it, vi } from "vitest";

import { DailySyncScheduler, millisecondsUntilNextRun, parseSyncTime } from "./scheduler.js";

describe("daily sync scheduler", () => {
  it("parses a valid local time", () => {
    expect(parseSyncTime("08:30")).toEqual([8, 30]);
  });

  it("rejects an invalid local time", () => {
    expect(() => parseSyncTime("25:00")).toThrowError(/超出有效范围/);
  });

  it("schedules tomorrow when today's time has passed", () => {
    const now = new Date(2026, 6, 11, 9, 0, 0);
    expect(millisecondsUntilNextRun(now, "08:30")).toBe(23.5 * 60 * 60 * 1000);
  });

  it("does not block local server startup on a remote grade check", async () => {
    const run = vi.fn();
    const scheduler = new DailySyncScheduler(
      { get: () => "08:30" } as never,
      { has: async () => true } as never,
      { run } as never,
      vi.fn(),
    );

    await scheduler.start();

    expect(run).not.toHaveBeenCalled();
    scheduler.stop();
  });
});
