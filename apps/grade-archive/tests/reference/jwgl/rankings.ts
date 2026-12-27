import { z } from "zod";
import { ParserChangedError } from "../../../src/domain/errors.js";
import { rankingSchema, type Ranking, type RankingUpdate } from "../../../src/domain/grade-rankings.js";
import type { CookieSession } from "./client.js";

const path = "/cjpmtj/cjpmtj_cxLnCjpmtjIndex.html";
const pageSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  totalCount: z.coerce.number().int().nonnegative(),
});
const numeric = z.union([z.number(), z.string().trim().regex(/^\d+(?:\.\d+)?$/).transform(Number)]);
const missing = (value: unknown) => value == null || value === "" || value === "--";

function parseRow(row: Record<string, unknown>, username: string, type: string): Ranking {
  const year = Number(row.XNM);
  const semester = String(row.XQM);
  if (row.XH !== username || String(row.TJLX) !== type || !["3", "12"].includes(semester)) {
    throw new ParserChangedError("教务排名的账号、类型或学期不匹配");
  }
  const number = (key: string) => missing(row[key]) ? null : numeric.parse(row[key]);
  const metric = (score: string, major: string, group: string, percent: string) => ({
    value: number(score),
    majorRank: number(major),
    classRank: number(group),
    majorPercent: missing(row[percent]) ? null : row[percent],
  });
  // 统计学期由教务指定，可能与成绩所属学期不同。
  const ranking = rankingSchema.parse({
    termCode: `${year}-${year + 1}-${semester === "3" ? 1 : 2}`,
    recordedAt: row.CZSJ,
    majorSize: number("NJZYRS"),
    classSize: number("BJRS"),
    weighted: metric("JQCJ", "PM", "BJJQCJPM", "JQPMBFB"),
    average: metric("PJCJ", "PJCJPM", "BJPJCJPM", "PJCJPMBFB"),
    weightedGpa: metric("JQJD", "JQJDPM", "BJJQJDPM", "JQJDPMBFB"),
    averageGpa: metric("PJJD", "PJJDPM", "BJPJJDPM", "PJJDPMBFB"),
  });
  if ([ranking.weighted, ranking.average, ranking.weightedGpa, ranking.averageGpa]
    .every(item => item.majorRank === null && item.classRank === null)) {
    throw new ParserChangedError("教务排名缺少名次");
  }
  return ranking;
}

export async function queryRankings(
  session: Pick<CookieSession, "request">, base: string, username: string,
): Promise<RankingUpdate> {
  // “全部学期”一次返回该统计类型的历史记录。两种类型独立刷新，共用成绩查询的登录会话。
  async function query(type: "1" | "2") {
    const rows: Ranking[] = [];
    let total: number | undefined;
    for (let page = 1; ; page++) {
      const response = await session.request(new URL(path + "?doType=query&gnmkdm=N309110", base).href, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          "x-requested-with": "XMLHttpRequest",
          referer: new URL(path + "?gnmkdm=N309110", base).href,
        },
        body: new URLSearchParams({
          xnm: "", xqm: "", tjlx: type, tjkssj: "", sfzx: "", xjzt: "", zyfx_id: "",
          _search: "false", nd: String(Date.now()), time: "0",
          "queryModel.showCount": "100", "queryModel.currentPage": String(page),
          "queryModel.sortName": "xnmc,xqmc,njmc,zymc,pm", "queryModel.sortOrder": "asc",
        }),
      });
      const { items, totalCount } = pageSchema.parse(await response.json());
      total ??= totalCount;
      if (total !== totalCount || rows.length + items.length > total || (!items.length && total)) {
        throw new ParserChangedError("教务排名分页不完整");
      }
      rows.push(...items.map(item => parseRow(item, username, type)));
      if (rows.length === total) break;
    }
    return rows.sort((a, b) => b.termCode.localeCompare(a.termCode) || b.recordedAt.localeCompare(a.recordedAt));
  }
  return { preview: await query("2").catch(() => null), result: await query("1").catch(() => null) };
}
