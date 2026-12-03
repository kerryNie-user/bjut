import { expect, it } from "vitest";
import { ZhengfangTimetableClient } from "./client.js";
import { CookieSession } from "../jwgl/client.js";
import { createDatabase } from "../db/database.js";
import { TimetableRepository } from "./repository.js";

const futureTerm = "2026-2027-2";
const openTerms = ["2026-2027-1", "2025-2026-2", "2025-2026-1", "2024-2025-2", "2024-2025-1"];
function timetableFixture({ closed = [futureTerm], transform = (_term: string, payload: Record<string, unknown>) => payload } = {}) {
  const queries: string[] = [];
  const session = new CookieSession(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.includes("Index")) return new Response('<select id="xnm"><option selected value="2026">2026</option></select><select id="xqm"><option selected value="12">2</option></select>');
    if (path.includes("AreaFive")) return new Response("校历不可用");
    if (path.includes("cxXsgrkb")) {
      const body = new URLSearchParams(String(init?.body));
      const year = Number(body.get("xnm"));
      const term = `${year}-${year + 1}-${body.get("xqm") === "3" ? 1 : 2}`;
      queries.push(term);
      const isClosed = closed.includes(term);
      return Response.json(transform(term, {
        xsxx: { XNM: String(year), XQM: body.get("xqm"), NJDM_ID: "2024" },
        xkkg: !isClosed, jfckbkg: true, xnxqsfkz: "false", kbList: [],
        sjkList: isClosed ? [] : [{ kcmc: `课程-${term}`, qsjsz: "1-2周" }], jxhjkcList: [],
      }));
    }
    throw new Error(`Unexpected fixture path ${path}`);
  });
  const client = new ZhengfangTimetableClient({ withSession: async (_credentials, operation) => operation(session, "https://jwglxt.bjut.edu.cn/") });
  return { queries, fetch: (term?: string) => client.fetch({ baseUrl: "https://jwglxt.bjut.edu.cn/", username: "fixture", password: "fixture" }, term) };
}

it("skips the unopened future default, synchronizes five open terms and preserves skipped cached revisions", async () => {
  const h = timetableFixture();
  const result = await h.fetch();
  expect(h.queries).toEqual([futureTerm, ...openTerms]);
  expect(result.currentTerm).toBe(openTerms[0]);
  expect(result.schedules.map(schedule => schedule.term.code)).toEqual(openTerms);
  const db = createDatabase(":memory:");
  try {
    const repository = new TimetableRepository(db);
    const previous = { ...result.schedules[0]!, term: { ...result.schedules[0]!.term, code: futureTerm, semester: 2 } };
    repository.save([previous], futureTerm);
    const cached = repository.view(futureTerm).snapshot;
    repository.save(result.schedules, result.currentTerm);
    expect(repository.view(futureTerm).snapshot).toEqual(cached);
    expect(repository.view().snapshot?.term.code).toBe(openTerms[0]);
  } finally { db.close(); }
});

it("uses the newest open term as the default while explicitly refreshing an older term", async () => {
  const h = timetableFixture();
  const result = await h.fetch("2025-2026-1");
  expect(result.currentTerm).toBe("2026-2027-1");
  expect(result.schedules.map(schedule => schedule.term.code)).toEqual(["2025-2026-1"]);
  expect(h.queries).toEqual([futureTerm, "2026-2027-1", "2025-2026-1"]);
});

it("reports an explicitly requested unopened term instead of returning a successful empty batch", async () => {
  const h = timetableFixture();
  await expect(h.fetch(futureTerm)).rejects.toMatchObject({ code: "TIMETABLE_NOT_OPEN", message: expect.stringContaining("尚未开放") });
  expect(h.queries).toEqual([futureTerm]);
});

it("reports when all semesters are unopened rather than saving an empty sync", async () => {
  const h = timetableFixture({ closed: [futureTerm, ...openTerms] });
  await expect(h.fetch()).rejects.toMatchObject({ code: "TIMETABLE_NOT_OPEN", message: expect.stringContaining("暂无已开放") });
});

it.each([
  { jfckbkg: false },
  { xnxqsfkz: "true" },
  { kbList: null },
  { xsxx: { XNM: "1999", XQM: "12", NJDM_ID: "2024" } },
])("does not skip permission, structure or identity errors even when xkkg is false: %j", async override => {
  const h = timetableFixture({ transform: (term, payload) => term === futureTerm ? { ...payload, ...override } : payload });
  await expect(h.fetch()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
  expect(h.queries).toEqual([futureTerm]);
});

it("fetches every enrolled semester through the official timetable endpoint", async () => {
  const queries: string[] = [];
  const session = new CookieSession(async (url, init) => {
    const path = new URL(url).pathname;
    if (path.includes("Index"))
      return new Response(
        '<select id="xnm"><option selected value="2025">2025</option></select><select id="xqm"><option selected value="12">2</option></select>',
      );
    if (path.includes("AreaFive")) return new Response("校历不可用");
    if (path.includes("cxXsgrkb")) {
      const p = new URLSearchParams(String(init?.body));
      queries.push(`${p.get("xnm")}:${p.get("xqm")}`);
      return Response.json({
        xsxx: { XNM: p.get("xnm"), XQM: p.get("xqm"), NJDM_ID: "2024" },
        xkkg: true,
        jfckbkg: true,
        kbList: [],
        sjkList: [],
        jxhjkcList: [],
      });
    }
    throw new Error(`Unexpected ${path}`);
  });
  const client = new ZhengfangTimetableClient({
    withSession: async (_credentials, operation) =>
      operation(session, "https://jwglxt.bjut.edu.cn/"),
  });
  const result = await client.fetch({
    baseUrl: "https://jwglxt.bjut.edu.cn/",
    username: "test",
    password: "secret",
  });
  expect(result.currentTerm).toBe("2025-2026-2");
  expect(queries).toEqual(["2025:12", "2025:3", "2024:12", "2024:3"]);
  expect(result.schedules).toHaveLength(4);
});
