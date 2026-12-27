import type { SemesterSummary } from "./grade-summary.js";
import { weightedRankings, type RankingHistory } from "./grade-rankings.js";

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

  for (const [termCode, row] of weightedRankings(history)) {
    const saved = byTerm.get(termCode);
    byTerm.set(termCode, {
      termCode, termName: saved?.termName ?? termCode,
      weightedAverage: saved?.weightedAverage ?? null, cumulativeAverage: saved?.cumulativeAverage ?? null,
      majorRank: row.weighted.majorRank, rankDate: row.recordedAt,
    });
  }
  return [...byTerm.values()].sort((a, b) => a.termCode.localeCompare(b.termCode));
}
