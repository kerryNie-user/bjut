import { describe, expect, it } from "vitest";

import { ParserChangedError } from "../../domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import { CourseRepository } from "../db/course-repository.js";
import { createDatabase } from "../db/database.js";
import { RankRepository } from "../db/rank-repository.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { SyncRepository } from "../db/sync-repository.js";
import { seedNumbersData } from "../import/seed-database.js";
import type { GradeSyncAdapter } from "./sync-service.js";
import { SyncService } from "./sync-service.js";

class MemoryCredentials implements CredentialStore {
  async save(): Promise<void> {}
  async read(): Promise<string> { return "secret"; }
  async has(): Promise<boolean> { return true; }
  async delete(): Promise<void> {}
}

describe("SyncService", () => {
  it("records parser failure and preserves existing courses", async () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    const ranks = new RankRepository(database);
    seedNumbersData(courses, ranks);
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
});
