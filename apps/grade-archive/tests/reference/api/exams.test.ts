import { expect, it, onTestFinished, vi } from "vitest";
import { ParserChangedError } from "../../../src/domain/errors.js";
import type { ExamResult } from "../../../src/domain/exams.js";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import type { ExamAdapter } from "../exams/client.js";
import { buildServer } from "../index.js";

const current = "2026-2027-1";
const previous = "2025-2026-2";
const result: ExamResult = {
  currentTerm: current, terms: [current, previous], termCode: current,
  exams: [{ name: "课程", courseCode: "C1", time: "2027-01-06(09:55-11:30)", location: "1教201", campus: "本部", seat: "" }],
};

async function fixture() {
  const database = createDatabase(":memory:");
  const settings = new SettingsRepository(database);
  const fetch = vi.fn<ExamAdapter["fetch"]>().mockResolvedValue(result);
  const read = vi.fn().mockResolvedValue("password");
  const app = buildServer({
    database, logger: false, examAdapter: { fetch },
    credentialStore: { read, has: vi.fn(), save: vi.fn(), delete: vi.fn() },
  });
  onTestFinished(() => app.close());
  const { csrfToken } = (await app.inject("/api/session")).json();
  const headers = { origin: "http://127.0.0.1:4319", "x-csrf-token": csrfToken };
  const sync = (query = "") => app.inject({ method: "POST", url: "/api/exams/sync" + query, headers });
  const view = async (query = "") => (await app.inject("/api/exams" + query)).json();
  return { app, fetch, settings, read, sync, view };
}

it("requires local CSRF and valid parameters and never logs in to read the cache", async () => {
  const { app, fetch, read, sync, view } = await fixture();
  expect(await view()).toMatchObject({ exams: [], terms: [], checkedAt: null });
  expect((await app.inject({ method: "POST", url: "/api/exams/sync" })).statusCode).toBe(403);
  expect((await app.inject("/api/exams?term=bad")).statusCode).toBe(400);
  expect((await sync("?username=other")).statusCode).toBe(400);
  expect((await sync()).json().code).toBe("MISSING_CREDENTIALS");
  expect(read).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("persists the last successful result and keeps historical and current queries separate", async () => {
  const { settings, fetch, sync, view } = await fixture();
  settings.set("username", "student");
  expect((await sync()).json()).toEqual({ termCode: current, examCount: 1 });
  const cached = await view();
  expect(cached).toMatchObject({ ...result, checkedAt: expect.any(String) });
  fetch.mockRejectedValueOnce(new ParserChangedError("考试安排不完整"));
  expect((await sync()).statusCode).toBe(502);
  expect(await view()).toEqual(cached);
  fetch.mockResolvedValueOnce({ ...result, termCode: previous, exams: [] });
  const query = "?term=" + previous;
  expect((await sync(query)).json()).toEqual({ termCode: previous, examCount: 0 });
  expect(fetch).toHaveBeenLastCalledWith({
    username: "student", password: "password", baseUrl: "https://jwglxt.bjut.edu.cn/",
  }, previous);
  expect(await view(query)).toMatchObject({ termCode: previous, checkedAt: expect.any(String), exams: [] });
  expect(await view()).toEqual(cached);
  settings.set("username", "other");
  expect(await view()).toMatchObject({ exams: [], checkedAt: null });
});

it("coalesces concurrent refreshes of the same account and term", async () => {
  const { settings, fetch, sync } = await fixture();
  settings.set("username", "student");
  let finish!: (value: ExamResult) => void;
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const requests = Promise.all([sync(), sync()]);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  finish(result);
  const responses = await requests;
  expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
  expect(fetch).toHaveBeenCalledOnce();
});
