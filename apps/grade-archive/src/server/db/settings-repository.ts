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

  getBoolean(key: string, fallback: boolean): boolean {
    const value = this.get(key);
    if (value === null) return fallback;
    if (value === "1") return true;
    if (value === "0") return false;
    throw new Error(`设置 ${key} 的布尔值无效：${value}`);
  }

  setBoolean(key: string, value: boolean): void {
    this.set(key, value ? "1" : "0");
  }
}
