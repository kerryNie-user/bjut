import { createHash } from "node:crypto";
import { rankingHistorySchema, type RankingHistory, type RankingUpdate } from "../../../src/domain/grade-rankings.js";
import type { SettingsRepository } from "./settings-repository.js";

function key(username: string) {
  return "grade_rankings:" + createHash("sha256").update(username).digest("hex");
}

export function readRankings(settings: SettingsRepository, username: string): RankingHistory | null {
  const saved = username && settings.get(key(username));
  if (!saved) return null;
  try {
    return rankingHistorySchema.parse(JSON.parse(saved));
  } catch {
    // 单独的排名缓存损坏时，成绩总览仍可读取。
    return null;
  }
}

export function storeRankings(settings: SettingsRepository, username: string, updates: RankingUpdate) {
  const previous = readRankings(settings, username);
  function merge(type: keyof RankingUpdate) {
    const rows = updates[type];
    const cached = previous?.[type].rows ?? [];
    if (rows === null || (!rows.length && cached.length)) return { rows: cached, stale: true };
    return { rows, stale: false };
  }
  const history = { preview: merge("preview"), result: merge("result") };
  settings.set(key(username), JSON.stringify(history));
  return history.preview.stale || history.result.stale;
}
