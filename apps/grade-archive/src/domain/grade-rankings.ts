import { z } from "zod";
import { termCodeSchema } from "./timetable.js";

const position = z.number().int().positive().nullable();
const metric = z.object({
  value: z.number().nullable(),
  majorRank: position,
  classRank: position,
  majorPercent: z.string().regex(/^\d+(?:\.\d+)?%$/).nullable(),
});

export const rankingSchema = z.object({
  termCode: termCodeSchema,
  recordedAt: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
  majorSize: position,
  classSize: position,
  weighted: metric,
  average: metric,
  weightedGpa: metric,
  averageGpa: metric,
});

const group = z.object({ rows: z.array(rankingSchema), stale: z.boolean() });
export const rankingHistorySchema = z.object({ preview: group, result: group });
export type Ranking = z.infer<typeof rankingSchema>;
export type RankingHistory = z.infer<typeof rankingHistorySchema>;
export type RankingUpdate = Record<keyof RankingHistory, Ranking[] | null>;

// 教务按开学时的统计学期存档，累计排名截至上一学期。原始记录和缓存保留统计学期。
export function rankingThroughTerm(statisticsTerm: string): string {
  const year = Number(statisticsTerm.slice(0, 4));
  return statisticsTerm.endsWith("-1") ? `${year - 1}-${year}-2` : `${year}-${year + 1}-1`;
}
