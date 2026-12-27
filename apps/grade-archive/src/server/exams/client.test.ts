import { expect, it } from "vitest";
import { CookieSession } from "../jwgl/client.js";
import { ZhengfangExamClient } from "./client.js";

const credentials = { username: "student", password: "fixture", baseUrl: "https://jwglxt.bjut.edu.cn/" };
const index = `
  <input id="isXs" value="true">
  <select id="cx_xnm">
    <option value="2027"></option><option selected value="2026"></option>
    <option value="2025"></option><option value="2024"></option>
  </select>
  <select id="cx_xqm"><option selected value="3">1</option><option value="12">2</option></select>`;
const login = '<form><input name="yhm"><input name="mm" type="password"></form>';
const row = {
  xh: "student", xm: "姓名", njmc: "2025", xnm: "2026", xqm: "3", kcmc: "课程甲", kch: "001",
  kssj: "2027-01-07(09:55-11:30)", cdmc: "1教201", cdxqmc: "本部", xqmc: "其他校区", zwh: 7,
};
const page = { items: [row], totalCount: 1, totalPage: 1, currentPage: 1 };

function fixture(pages: unknown[], html = index) {
  const queries: URLSearchParams[] = [];
  const session = new CookieSession(async (url, init) => {
    const target = new URL(url);
    if (target.pathname !== "/kwgl/kscx_cxXsksxxIndex.html" || target.searchParams.get("gnmkdm") !== "N358105")
      throw new Error("unexpected exam URL");
    if (init?.method === "GET") return new Response(html);
    if (init?.method !== "POST" || target.searchParams.get("doType") !== "query") throw new Error("unexpected query");
    queries.push(new URLSearchParams(String(init.body)));
    const payload = pages[queries.length - 1];
    return typeof payload === "string" ? new Response(payload) : Response.json(payload);
  });
  const client = new ZhengfangExamClient({
    withSession: async (_credentials, operation) => operation(session, credentials.baseUrl),
  });
  return { queries, fetch: (term?: string) => client.fetch(credentials, term) };
}

it("reads all pages of student exams, orders the dates and keeps only display fields", async () => {
  const first = { ...page, totalCount: 3, totalPage: 2 };
  const h = fixture([first, { ...first, currentPage: 2, items: [
    { ...row, kcmc: "课程乙", kssj: null, cdmc: null, zwh: null },
    { ...row, kcmc: "课程丙", kssj: "2027-01-07(08:00-09:35)" },
  ] }]);
  const result = await h.fetch();
  expect(h.queries.map(q => [q.get("xnm"), q.get("xqm"), q.get("queryModel.currentPage")]))
    .toEqual([["2026", "3", "1"], ["2026", "3", "2"]]);
  expect(result.terms).toEqual(["2026-2027-1", "2025-2026-2", "2025-2026-1"]);
  expect(result.currentTerm).toBe(result.termCode);
  expect(result.exams.map(item => item.name)).toEqual(["课程丙", "课程甲", "课程乙"]);
  expect(result.exams[1]).toEqual({
    name: "课程甲", courseCode: "001", time: row.kssj, location: "1教201", campus: "本部", seat: "7",
  });
  expect(result.exams[2]).toMatchObject({ time: "", location: "", seat: "" });
});

it("queries the selected spring term, keeps the official default and joins split dates", async () => {
  const h = fixture([{ ...page, items: [
    { ...row, xnm: "2025", xqm: "12", ksrq: "2026-06-22", kssj: "08:00-09:35" },
  ] }]);
  const result = await h.fetch("2025-2026-2");
  expect(h.queries[0]?.get("xqm")).toBe("12");
  expect(result.currentTerm).toBe("2026-2027-1");
  expect(result.termCode).toBe("2025-2026-2");
  expect(result.exams[0]?.time).toBe("2026-06-22 08:00-09:35");
});

it("accepts a confirmed empty page and queries an explicitly selected term beyond the menu default", async () => {
  const h = fixture([{ items: [], currentPage: 1, totalCount: 0, totalPage: 0 },
    { ...page, items: [{ ...row, xqm: "12" }] }]);
  expect((await h.fetch()).exams).toEqual([]);
  const result = await h.fetch("2026-2027-2");
  expect(result.terms).toContain("2026-2027-2");
  expect(result.exams).toHaveLength(1);
  expect(h.queries[1]?.get("xqm")).toBe("12");
});

it("recognizes an expired session at either step and refuses non-student pages", async () => {
  for (const h of [fixture([], login), fixture([login])]) {
    await expect(h.fetch()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
  }
  const h = fixture([page], index.replace('value="true"', 'value="false"'));
  await expect(h.fetch()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
  expect(h.queries).toHaveLength(0);
});

it.each([
  [{ ...page, items: [{ ...row, xh: "other" }] }],
  [{ ...page, items: [{ ...row, xqm: "12" }] }],
  [{ ...page, items: [{ ...row, xnm: "2024" }] }],
  [{ ...page, items: [{ ...row, kcmc: " " }] }],
  [{ ...page, totalCount: 2 }],
  [{ ...page, currentPage: 2 }],
  [{ items: [] }],
  ["<html>暂不可用</html>"],
])("rejects incomplete or unrelated responses (%#)", async payload => {
  await expect(fixture([payload]).fetch()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
});
