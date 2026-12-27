import { expect, it } from "vitest";
import { gradeTrend } from "./grade-trend.js";

function term(termCode: string, weightedPoints: number, includedCredits: number) {
  return { termCode, termName: termCode, weightedPoints, includedCredits,
    weightedAverage: includedCredits ? weightedPoints / includedCredits : null };
}

it("按学期累计原始加权分与学分，零分计入，未出分学期不产生虚假数据点", () => {
  const data = gradeTrend([term("2025-2026-2", 90, 1), term("2024-2025-2", 0, 0),
    term("2024-2025-1", 320, 4), term("2026-2027-1", 0, 1.5)]);
  expect(data.map(point => point.weightedAverage)).toEqual([80, 90, 0]);
  expect(data.map(point => point.cumulativeAverage)).toEqual([80, 82, 410 / 6.5]);
  expect(gradeTrend([])).toEqual([]);
});

it("春季开学的排名归到上一年秋季，同一学期取最新名次，保留缺口和仅有排名的学期", () => {
  const metric = { value: 85, majorRank: 10, majorPercent: null, classRank: 2 };
  const row = {
    termCode: "2024-2025-2", recordedAt: "2025-02-18 00:00:00", classSize: 24, majorSize: 90,
    weighted: { ...metric, majorRank: 7 }, average: metric, weightedGpa: metric, averageGpa: metric,
  };
  const data = gradeTrend([term("2024-2025-2", 360, 4), term("2025-2026-1", 80, 1)], {
    preview: { stale: false, rows: [row, { ...row, termCode: "2025-2026-2", recordedAt: "2026-03-10 11:00:00" }] },
    result: { stale: false, rows: [{ ...row, recordedAt: "2025-03-01 00:00:00", weighted: { ...metric, majorRank: 5 } }] },
  });
  expect(data.map(p => p.termCode)).toEqual(["2024-2025-1", "2024-2025-2", "2025-2026-1"]);
  expect(data.map(p => p.majorRank)).toEqual([5, null, 7]);
  expect(data.map(p => p.cumulativeAverage)).toEqual([null, 90, 88]);
  expect(data[0]?.rankDate).toBe("2025-03-01 00:00:00");
});

it("秋季开学的排名跨学年归到春季，保留统计日期，重复读取不会移动原始记录", () => {
  const metric = { value: 90, majorRank: 8, majorPercent: null, classRank: 3 };
  const row = {
    termCode: "2026-2027-1", recordedAt: "2026-09-01 08:00:00", classSize: 30, majorSize: 90,
    weighted: metric, average: metric, weightedGpa: metric, averageGpa: metric,
  };
  const history = { preview: { stale: true, rows: [row] }, result: { stale: false, rows: [] } };
  const terms = [term("2025-2026-2", 180, 2), term("2026-2027-1", 87, 1)];
  const data = gradeTrend(terms, history);
  expect(data).toMatchObject([
    { termCode: "2025-2026-2", majorRank: 8, rankDate: row.recordedAt, cumulativeAverage: 90 },
    { termCode: "2026-2027-1", majorRank: null, rankDate: null, cumulativeAverage: 89 },
  ]);
  expect(row.termCode).toBe("2026-2027-1");
  expect(gradeTrend(terms, history)).toEqual(data);
});
