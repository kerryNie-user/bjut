import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { RankSnapshot } from "../../domain/rank.js";
import { DataIntegrityError } from "../../domain/errors.js";

const rankRowSchema = z.object({
  term_code: z.string(),
  rank: z.number().int().positive(),
  cohort_size: z.number().int().positive(),
  recorded_at: z.string(),
  source: z.enum(["numbers", "jwgl", "manual"]),
});

export class RankRepository {
  constructor(private readonly database: DatabaseSync) {}

  list(): RankSnapshot[] {
    const rows = this.database
      .prepare(`
        SELECT term_code, rank, cohort_size, recorded_at, source
        FROM rank_snapshots
        ORDER BY term_code, recorded_at
      `)
      .all();

    return rows.map((row) => {
      const parsed = rankRowSchema.safeParse(row);
      if (!parsed.success) {
        throw new DataIntegrityError("排名数据库记录不符合领域结构", { cause: parsed.error });
      }
      return {
        termCode: parsed.data.term_code,
        rank: parsed.data.rank,
        cohortSize: parsed.data.cohort_size,
        recordedAt: parsed.data.recorded_at,
        source: parsed.data.source,
      };
    });
  }

  latest(): RankSnapshot | null {
    return this.list().at(-1) ?? null;
  }

  upsertMany(ranks: readonly RankSnapshot[]): void {
    const statement = this.database.prepare(`
      INSERT INTO rank_snapshots (term_code, rank, cohort_size, recorded_at, source)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(term_code, source) DO UPDATE SET
        rank = excluded.rank,
        cohort_size = excluded.cohort_size,
        recorded_at = excluded.recorded_at
    `);

    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const rank of ranks) {
        statement.run(rank.termCode, rank.rank, rank.cohortSize, rank.recordedAt, rank.source);
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
