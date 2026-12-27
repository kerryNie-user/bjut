// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { readRankings, storeRankings } from "../db/ranking-history.js";
import { queryRankings } from "./rankings.js";

const row = {
  XH: "student", XM: "不应保存", XNM: "2025", XQM: "12", TJLX: "2", CZSJ: "2026-03-16 18:00:00",
  BJRS: "18", NJZYRS: 54, JQCJ: "88.01", PM: 9, BJJQCJPM: "4", JQPMBFB: "16.67%",
  PJCJ: 87, PJCJPM: 12, BJPJCJPM: 5, JQJD: 3.6, JQJDPM: 8, BJJQJDPM: 3,
  PJJD: 3.4, PJJDPM: 7, BJPJJDPM: "3",
};
const base = "https://example.org/";
const page = (items: unknown[], totalCount = items.length) => Response.json({ items, totalCount });

it("按教务统计学期读取全部分页，两类排名分开，账号与原始字段不进入缓存", async () => {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    expect(new URL(url).searchParams.get("gnmkdm")).toBe("N309110");
    const query = init?.body as URLSearchParams;
    expect(query.get("xnm")).toBe("");
    expect(query.get("xqm")).toBe("");
    if (query.get("tjlx") === "1") return page([{ ...row, TJLX: "1", PM: 8 }]);
    return query.get("queryModel.currentPage") === "1"
      ? page([{ ...row, XQM: "3" }], 2) : page([row], 2);
  });
  const update = await queryRankings({ request }, base, "student");
  expect(request).toHaveBeenCalledTimes(3);
  expect(update.preview?.map(item => item.termCode)).toEqual(["2025-2026-2", "2025-2026-1"]);
  expect(update.preview?.[0]).toMatchObject({
    majorSize: 54, classSize: 18,
    weighted: { value: 88.01, majorRank: 9, classRank: 4, majorPercent: "16.67%" },
    average: { majorRank: 12, classRank: 5, majorPercent: null },
    weightedGpa: { majorRank: 8 }, averageGpa: { majorRank: 7 },
  });
  expect(update.result?.[0]?.weighted.majorRank).toBe(8);
  expect(JSON.stringify(update)).not.toMatch(/student|不应保存/);
});

it.each([
  { XH: "other" }, { XQM: "4" }, { TJLX: "1" }, { PM: 0 }, { CZSJ: null },
])("拒绝账号、统计类型或记录异常的响应 %j", async invalid => {
  const session = { request: async () => page([{ ...row, ...invalid }]) };
  expect((await queryRankings(session, base, "student")).preview).toBeNull();
});

it("断网、空响应和缺页只回退到当前账号对应类型的上次记录", async () => {
  const db = createDatabase(":memory:");
  try {
    const settings = new SettingsRepository(db);
    const initial = await queryRankings({ request: async () => page([row]) }, base, "student");
    storeRankings(settings, "student", initial);
    const request = vi.fn().mockResolvedValueOnce(page([row], 2)).mockResolvedValueOnce(page([], 2))
      .mockResolvedValueOnce(page([{ ...row, TJLX: "1", PM: 7 }]));
    const update = await queryRankings({ request }, base, "student");
    expect(update.preview).toBeNull();
    expect(storeRankings(settings, "student", update)).toBe(true);
    expect(readRankings(settings, "student")).toMatchObject({
      preview: { stale: true, rows: [{ weighted: { majorRank: 9 } }] },
      result: { stale: false, rows: [{ weighted: { majorRank: 7 } }] },
    });
    storeRankings(settings, "student", { preview: [], result: null });
    expect(readRankings(settings, "student")?.preview.rows).toEqual(initial.preview);
    expect(readRankings(settings, "student")?.result.rows).toEqual(update.result);
    expect(readRankings(settings, "other")).toBeNull();
    expect(readRankings(settings, "")).toBeNull();
  } finally {
    db.close();
  }
});
