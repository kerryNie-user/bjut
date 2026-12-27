import { expect, it, onTestFinished } from "vitest";
import type { ExamResult } from "../../../src/domain/exams.js";
import { createDatabase } from "../db/database.js";
import { ExamRepository } from "./repository.js";

const current = "2026-2027-1";
const prior = "2025-2026-2";
const sample: ExamResult = {
  currentTerm: current,
  terms: [current, prior],
  termCode: current,
  exams: [{
    name: "操作系统",
    courseCode: "CS1",
    time: "2027-01-05(08:00-09:35)",
    location: "1教101",
    campus: "本部",
    seat: "",
  }],
};

function repository() {
  const db = createDatabase(":memory:");
  onTestFinished(() => db.close());
  return new ExamRepository(db);
}

it("isolates cached exams and term lists by account", () => {
  const repo = repository();
  repo.save("alice", sample);
  for (const username of ["", "bob"]) {
    expect(repo.view(username)).toEqual({
      currentTerm: null, terms: [], termCode: null, checkedAt: null, exams: [],
    });
  }
  repo.save("bob", { ...sample, exams: [] });
  expect(repo.view("alice").exams).toEqual(sample.exams);
  expect(repo.view("bob").exams).toEqual([]);
});

it("distinguishes an unchecked term from an empty one and preserves each term's snapshot", () => {
  const repo = repository();
  repo.save("alice", sample);
  const first = repo.view("alice");
  expect(first).toMatchObject({ ...sample, checkedAt: expect.any(String) });
  expect(repo.view("alice", prior)).toMatchObject({ checkedAt: null, exams: [] });
  repo.save("alice", { ...sample, termCode: prior, exams: [], terms: [...sample.terms, "2002-2003-1"] });
  expect(repo.view("alice", prior)).toMatchObject({ checkedAt: expect.any(String), exams: [] });
  expect(repo.view("alice")).toEqual(first);
  expect(() => repo.save("alice", { ...sample, currentTerm: "bad", exams: [] })).toThrow();
  expect(repo.view("alice")).toEqual(first);
  repo.save("alice", { ...sample, exams: [] });
  expect(repo.view("alice").exams).toEqual([]);
});

it("uses the latest official default after a rollover while retaining cached terms", () => {
  const repo = repository();
  const next = "2026-2027-2";
  repo.save("alice", { ...sample, termCode: prior, exams: [] });
  repo.save("alice", sample);
  repo.save("alice", { currentTerm: next, terms: [next, prior], termCode: prior, exams: [] });
  expect(repo.view("alice")).toEqual({
    currentTerm: next, terms: [next, current, prior], termCode: next, checkedAt: null, exams: [],
  });
  expect(repo.view("alice", current).exams).toEqual(sample.exams);
});
