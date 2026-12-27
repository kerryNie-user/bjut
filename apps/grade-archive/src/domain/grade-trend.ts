import type { SemesterSummary } from "./grade-summary.js";
import { rankingThroughTerm, type RankingHistory } from "./grade-rankings.js";

type Term = Pick<SemesterSummary, "termCode" | "termName" | "weightedAverage" | "weightedPoints" | "includedCredits">;
export interface TrendPoint {
  termCode: string;
  termName: string;
  weightedAverage: number | null;
  cumulativeAverage: number | null;
  majorRank: number | null;
  rankDate: string | null;
}

export function gradeTrend(semesters: readonly Term[], history?: RankingHistory | null) {
  const byTerm = new Map<string, TrendPoint>();
  let points = 0;
  let credits = 0;
  for (const term of semesters.toSorted((a, b) => a.termCode.localeCompare(b.termCode))) {
    if (!term.includedCredits || term.weightedAverage === null) continue;
    points += term.weightedPoints;
    credits += term.includedCredits;
    byTerm.set(term.termCode, {
      termCode: term.termCode, termName: term.termName,
      weightedAverage: term.weightedAverage, cumulativeAverage: points / credits,
      majorRank: null, rankDate: null,
    });
  }

  // 同一统计学期只取教务最近一次加权成绩专业名次，不从本地成绩推算。
  for (const row of [...(history?.result.rows ?? []), ...(history?.preview.rows ?? [])]) {
    const termCode = rankingThroughTerm(row.termCode);
    const saved = byTerm.get(termCode);
    if (row.weighted.majorRank === null || (saved?.rankDate && saved.rankDate >= row.recordedAt)) continue;
    byTerm.set(termCode, {
      termCode, termName: saved?.termName ?? termCode,
      weightedAverage: saved?.weightedAverage ?? null, cumulativeAverage: saved?.cumulativeAverage ?? null,
      majorRank: row.weighted.majorRank, rankDate: row.recordedAt,
    });
  }
  return [...byTerm.values()].sort((a, b) => a.termCode.localeCompare(b.termCode));
}
