import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

export interface SyncRun {
  readonly id: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly status: "running" | "succeeded" | "failed";
  readonly fetchedCount: number;
  readonly insertedCount: number;
  readonly updatedCount: number;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

const rowSchema = z.object({
  id: z.number().int(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  fetched_count: z.number().int(),
  inserted_count: z.number().int(),
  updated_count: z.number().int(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
});

function mapRow(row: unknown): SyncRun {
  const parsed = rowSchema.parse(row);
  return {
    id: parsed.id,
    startedAt: parsed.started_at,
    finishedAt: parsed.finished_at,
    status: parsed.status,
    fetchedCount: parsed.fetched_count,
    insertedCount: parsed.inserted_count,
    updatedCount: parsed.updated_count,
    errorCode: parsed.error_code,
    errorMessage: parsed.error_message,
  };
}

export class SyncRepository {
  constructor(private readonly database: DatabaseSync) {}

  start(): number {
    const result = this.database
      .prepare("INSERT INTO sync_runs (started_at, status) VALUES (CURRENT_TIMESTAMP, 'running')")
      .run();
    return Number(result.lastInsertRowid);
  }

  succeed(id: number, fetched: number, inserted: number, updated: number): void {
    this.database
      .prepare(`
        UPDATE sync_runs SET finished_at = CURRENT_TIMESTAMP, status = 'succeeded',
          fetched_count = ?, inserted_count = ?, updated_count = ? WHERE id = ?
      `)
      .run(fetched, inserted, updated, id);
  }

  fail(id: number, code: string, message: string): void {
    this.database
      .prepare(`
        UPDATE sync_runs SET finished_at = CURRENT_TIMESTAMP, status = 'failed',
          error_code = ?, error_message = ? WHERE id = ?
      `)
      .run(code, message, id);
  }

  list(): SyncRun[] {
    return this.database
      .prepare(`
        SELECT id, started_at, finished_at, status, fetched_count, inserted_count,
               updated_count, error_code, error_message
        FROM sync_runs ORDER BY id DESC LIMIT 100
      `)
      .all()
      .map(mapRow);
  }

  latest(): SyncRun | null {
    return this.list()[0] ?? null;
  }

  latestSuccessful(): SyncRun | null {
    return this.list().find((run) => run.status === "succeeded") ?? null;
  }
}
