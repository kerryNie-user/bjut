import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

export class SettingsRepository {
  constructor(private readonly database: DatabaseSync) {}

  get(key: string): string | null {
    const row = this.database.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    if (row === undefined) return null;
    return z.object({ value: z.string() }).parse(row).value;
  }

  set(key: string, value: string): void {
    this.database
      .prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `)
      .run(key, value);
  }
}
