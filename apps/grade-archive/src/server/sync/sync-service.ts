import type { Course } from "../../domain/course.js";
import { AppError, MissingCredentialsError } from "../../domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { CourseRepository } from "../db/course-repository.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import type { SyncRepository, SyncRun } from "../db/sync-repository.js";
import { reconcileOfficialHistory } from "./grade-reconciler.js";

export interface SyncCredentials {
  readonly baseUrl: string;
  readonly username: string;
  readonly password: string;
}

export interface GradeSyncAdapter {
  fetchGrades(credentials: SyncCredentials): Promise<readonly Course[]>;
}

export class SyncService {
  private pending: Promise<SyncRun> | null = null;
  constructor(
    private readonly courses: CourseRepository,
    private readonly syncRuns: SyncRepository,
    private readonly settings: SettingsRepository,
    private readonly credentials: CredentialStore,
    private readonly adapter: GradeSyncAdapter,
  ) {}

  run(): Promise<SyncRun> {
    if (this.pending) return this.pending;
    this.pending = this.perform().finally(() => { this.pending = null; });
    return this.pending;
  }

  private async perform(): Promise<SyncRun> {
    const runId = this.syncRuns.start();
    try {
      const username = this.settings.get("username");
      if (username === null || username.length === 0) throw new MissingCredentialsError();
      const password = await this.credentials.read(username);
      const baseUrl = this.settings.get("base_url") ?? "https://jwglxt.bjut.edu.cn/";
      const grades = await this.adapter.fetchGrades({ baseUrl, username, password });
      const reconciled = reconcileOfficialHistory(this.courses.list(), grades);
      const result = this.courses.replaceAuthoritativeHistory(reconciled);
      this.syncRuns.succeed(runId, reconciled.length, result.inserted, result.updated);
      const completed = this.syncRuns.latest();
      if (completed === null) throw new Error(`同步记录 ${runId} 写入后无法读取`);
      return completed;
    } catch (error) {
      const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
      const message = error instanceof Error ? error.message : `抛出了非 Error 值：${String(error)}`;
      this.syncRuns.fail(runId, code, message);
      throw error;
    }
  }
}
