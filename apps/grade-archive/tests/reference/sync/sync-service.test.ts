import { describe, expect, it, vi } from "vitest";

import type { Course } from "../../../src/domain/course.js";
import { AuthenticationError, ParserChangedError } from "../../../src/domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import { CourseRepository } from "../db/course-repository.js";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { SyncRepository } from "../db/sync-repository.js";
import type { GradeSyncAdapter } from "./sync-service.js";
import { SyncService } from "./sync-service.js";

class MemoryCredentials implements CredentialStore {
  async save(): Promise<void> {}
  async read(): Promise<string> { return "secret"; }
  async has(): Promise<boolean> { return true; }
  async delete(): Promise<void> {}
}

function course(overrides: Partial<Course> = {}): Course {
  return {
    id: "jwgl:math",
    externalId: "2024-2025-1:math",
    courseCode: "MATH101",
    name: "高等数学",
    termCode: "2024-2025-1",
    termName: "2024-2025-1",
    scoreNumeric: 89,
    scoreText: "89",
    credits: 5.5,
    category: "公共基础必修课",
    inclusionStatus: "included",
    inclusionSource: "rule",
    source: "jwgl",
    ...overrides,
  };
}

describe("SyncService", () => {
  it("shares one authentication attempt and run record across concurrent callers, then permits an explicit retry", async () => {
    const database = createDatabase(":memory:");
    const settings = new SettingsRepository(database);
    settings.set("username", "student");
    const syncRuns = new SyncRepository(database);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetchGrades = vi.fn(async () => { await gate; throw new AuthenticationError("账号暂时锁定"); });
    const service = new SyncService(new CourseRepository(database), syncRuns, settings, new MemoryCredentials(), { fetchGrades });
    const first = service.run();
    expect(service.run()).toBe(first);
    const failures = Promise.allSettled([first, service.run()]);
    release();
    await failures;
    expect(fetchGrades).toHaveBeenCalledOnce();
    expect(syncRuns.list()).toHaveLength(1);
    expect(syncRuns.latest()?.status).toBe("failed");
    await expect(service.run()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(fetchGrades).toHaveBeenCalledTimes(2);
    expect(syncRuns.list()).toHaveLength(2);
    database.close();
  });

  it("records parser failure and preserves existing courses", async () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    courses.upsertMany([course()]);
    const settings = new SettingsRepository(database);
    settings.set("username", "student");
    settings.set("base_url", "https://jwglxt.bjut.edu.cn/");
    const adapter: GradeSyncAdapter = {
      fetchGrades: async () => { throw new ParserChangedError("成绩字段发生变化"); },
    };
    const syncRuns = new SyncRepository(database);
    const service = new SyncService(courses, syncRuns, settings, new MemoryCredentials(), adapter);
    const before = courses.list();

    await expect(service.run()).rejects.toMatchObject({ code: "PARSER_CHANGED" });

    expect(courses.list()).toEqual(before);
    expect(syncRuns.latest()).toMatchObject({
      status: "failed",
      errorCode: "PARSER_CHANGED",
      errorMessage: "成绩字段发生变化",
    });
  });

  it("replaces official history with fetched official grades", async () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    courses.upsertMany([course()]);
    const settings = new SettingsRepository(database);
    settings.set("username", "student");
    const official = course({
      id: "jwgl:math-updated",
      externalId: "2024-2025-1:math-updated",
      name: "高等数学(工)-1",
      scoreNumeric: 94,
      scoreText: "94",
    });
    const adapter: GradeSyncAdapter = { fetchGrades: async () => ({ courses: [official] }) };
    const syncRuns = new SyncRepository(database);
    const service = new SyncService(courses, syncRuns, settings, new MemoryCredentials(), adapter);

    await expect(service.run()).resolves.toMatchObject({ status: "succeeded", fetchedCount: 1 });
    expect(courses.list()).toEqual([
      official,
    ]);
  });

  it("records reconciliation failure without changing courses", async () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    courses.upsertMany([course()]);
    const settings = new SettingsRepository(database);
    settings.set("username", "student");
    const syncRuns = new SyncRepository(database);
    const duplicate = course({ id: "jwgl:duplicate" });
    const service = new SyncService(
      courses,
      syncRuns,
      settings,
      new MemoryCredentials(),
      { fetchGrades: async () => ({ courses: [course(), duplicate] }) },
    );
    const before = courses.list();

    await expect(service.run()).rejects.toMatchObject({ code: "DATA_INTEGRITY" });
    expect(courses.list()).toEqual(before);
    expect(syncRuns.latest()).toMatchObject({ status: "failed", errorCode: "DATA_INTEGRITY" });
  });
});
