import { expect, it } from "vitest";
import { ZhengfangTimetableClient } from "./client.js";
import { CookieSession } from "../jwgl/client.js";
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
