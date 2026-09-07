import { expect, it } from "vitest";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { TimetableRepository } from "./repository.js";
import { TimetableService } from "./service.js";
it("coalesces concurrent sync and preserves last good data after failure", async () => {
  const db = createDatabase(":memory:");
  const repository = new TimetableRepository(db);
  const settings = new SettingsRepository(db);
  settings.set("username", "test");
  let calls = 0,
    fail = false;
  const adapter = {
    fetch: async () => {
      calls++;
      await Promise.resolve();
      if (fail) throw new Error("offline");
      return {
        currentTerm: "2026-2027-1",
        schedules: [
          {
            term: {
              code: "2026-2027-1",
              year: 2026,
              semester: 1,
              startDate: null,
              maxWeek: 20,
            },
            lessons: [],
            periods: [],
          },
        ],
      };
    },
  };
  const service = new TimetableService(
    repository,
    settings,
    { read: async () => "secret" },
    adapter,
  );
  try {
    await Promise.all([service.sync(), service.sync()]);
    expect(calls).toBe(1);
    expect(repository.view().revisions).toHaveLength(1);
    fail = true;
    await expect(service.sync()).rejects.toThrow("offline");
    expect(repository.view().revisions).toHaveLength(1);
  } finally {
    db.close();
  }
});
