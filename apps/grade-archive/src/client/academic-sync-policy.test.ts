import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => { sessionStorage.clear(); vi.resetModules(); });

it("keeps the automatic cooldown across full-page reloads and eventually permits another check", async () => {
  const firstPage = await import("./academic-sync-policy");
  expect(firstPage.beginAutomaticAcademicSync("timetable:current", 100_000)).toBe(true);
  vi.resetModules();
  const reopenedPage = await import("./academic-sync-policy");
  expect(reopenedPage.beginAutomaticAcademicSync("timetable:current", 101_000)).toBe(false);
  expect(reopenedPage.beginAutomaticAcademicSync("timetable:current", 400_000)).toBe(true);
});

it("shares one in-flight automatic slot across grades and all timetable terms", async () => {
  const policy = await import("./academic-sync-policy");
  expect(policy.beginAutomaticAcademicSync("grades", 100_000)).toBe(true);
  expect(policy.beginAutomaticAcademicSync("timetable:all", 100_000)).toBe(false);
  expect(policy.beginAutomaticAcademicSync("timetable:other", 100_000)).toBe(false);
  policy.finishAutomaticAcademicSync();
  expect(policy.beginAutomaticAcademicSync("timetable:other", 100_000)).toBe(true);
  policy.finishAutomaticAcademicSync();
});

it("keeps rejected credentials paused across reloads and resumes after explicit credential recovery", async () => {
  const firstPage = await import("./academic-sync-policy");
  firstPage.pauseAutomaticAcademicSync({ code: "AUTHENTICATION_FAILED" });
  vi.resetModules();
  const reopenedPage = await import("./academic-sync-policy");
  expect(reopenedPage.beginAutomaticAcademicSync("timetable:other")).toBe(false);
  reopenedPage.resetAutomaticAcademicSync();
  expect(reopenedPage.beginAutomaticAcademicSync("timetable:other")).toBe(true);
});
