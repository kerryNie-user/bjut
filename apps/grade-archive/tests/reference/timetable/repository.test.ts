import { expect, it } from "vitest";
import { createDatabase } from "../db/database.js";
import { TimetableRepository } from "./repository.js";
import type { TimetableData } from "../../../src/domain/timetable.js";

export const sample: TimetableData = {
  term: {
    code: "2026-2027-1",
    year: 2026,
    semester: 1,
    startDate: "2026-09-07",
    maxWeek: 20,
  },
  lessons: [
    {
      key: "a",
      name: "操作系统",
      courseCode: "CS1",
      teacher: "教师",
      location: "1教",
      campusId: "1",
      campus: "本部",
      day: 1,
      startPeriod: 1,
      endPeriod: 2,
      weeks: [1, 3],
      weekText: "1,3周",
      note: "",
    },
  ],
  periods: [{ campusId: "1", period: 1, startTime: "08:00", endTime: "08:45" }],
};
it("keeps immutable revisions, deduplicates unchanged refreshes and accepts a verified empty timetable", () => {
  const db = createDatabase(":memory:");
  const repo = new TimetableRepository(db);
  try {
    repo.save([sample], sample.term.code);
    repo.save([sample], sample.term.code);
    const first = repo.view(sample.term.code);
    expect(first.revisions).toHaveLength(1);
    repo.save(
      [
        {
          ...sample,
          lessons: [{ ...sample.lessons[0]!, key: "b", location: "2教" }],
        },
      ],
      sample.term.code,
    );
    expect(repo.view(sample.term.code).revisions).toHaveLength(2);
    expect(
      repo.view(sample.term.code, first.revisions[0]!.id).snapshot?.lessons[0]
        ?.location,
    ).toBe("1教");
    expect(repo.view(sample.term.code).snapshot?.revision).toMatchObject({
      added: 1,
      removed: 1,
    });
    repo.save([{ ...sample, lessons: [] }], sample.term.code);
    expect(repo.view(sample.term.code).snapshot?.lessons).toEqual([]);
  } finally {
    db.close();
  }
});
it("rolls back the entire batch on invalid data", () => {
  const db = createDatabase(":memory:");
  const repo = new TimetableRepository(db);
  try {
    repo.save([sample], sample.term.code);
    expect(() =>
      repo.save(
        [
          { ...sample, lessons: [] },
          { ...sample, term: { ...sample.term, code: "broken" } },
        ],
        sample.term.code,
      ),
    ).toThrow();
    expect(repo.view().snapshot?.lessons).toHaveLength(1);
  } finally {
    db.close();
  }
});

it("advances the default on a newer single-term refresh without rolling back for historical queries", () => {
  const db = createDatabase(":memory:");
  const repo = new TimetableRepository(db);
  const prior = { ...sample, term: { ...sample.term, code: "2025-2026-2", year: 2025, semester: 2 } };
  try {
    repo.save([prior], prior.term.code);
    repo.save([sample]);
    expect(repo.latestTerm()).toBe(sample.term.code);
    expect(repo.view().currentTerm).toBe(sample.term.code);
    repo.save([prior]);
    expect(repo.view().snapshot?.term.code).toBe(sample.term.code);
    expect(repo.view(prior.term.code).snapshot?.term.code).toBe(prior.term.code);
  } finally { db.close(); }
});
