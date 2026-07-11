import { SettingsError } from "../../domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import type { SyncRepository } from "../db/sync-repository.js";
import type { SyncService } from "./sync-service.js";

export function parseSyncTime(value: string): readonly [number, number] {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (match === null) throw new SettingsError("同步时间必须使用 HH:mm 格式");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new SettingsError("同步时间超出有效范围");
  return [hour, minute];
}

export function millisecondsUntilNextRun(now: Date, localTime: string): number {
  const [hour, minute] = parseSyncTime(localTime);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

function timestamp(value: string): number {
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) throw new SettingsError(`无法解析同步时间 ${value}`);
  return parsed;
}

export class DailySyncScheduler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly settings: SettingsRepository,
    private readonly credentials: CredentialStore,
    private readonly syncRuns: SyncRepository,
    private readonly syncService: SyncService,
    private readonly onError: (error: unknown) => void,
  ) {}

  async start(): Promise<void> {
    try {
      if (await this.hasCredentials() && this.isStale()) await this.syncService.run();
    } catch (error) {
      this.onError(error);
    }
    this.schedule();
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async hasCredentials(): Promise<boolean> {
    const username = this.settings.get("username");
    return username !== null && username.length > 0 && this.credentials.has(username);
  }

  private isStale(): boolean {
    const latest = this.syncRuns.latestSuccessful();
    return latest === null || latest.finishedAt === null || Date.now() - timestamp(latest.finishedAt) > 86_400_000;
  }

  private schedule(): void {
    const syncTime = this.settings.get("sync_time") ?? "08:30";
    this.timer = setTimeout(() => {
      void this.runScheduled().finally(() => this.schedule());
    }, millisecondsUntilNextRun(new Date(), syncTime));
  }

  private async runScheduled(): Promise<void> {
    try {
      if (await this.hasCredentials()) await this.syncService.run();
    } catch (error) {
      this.onError(error);
    }
  }
}
