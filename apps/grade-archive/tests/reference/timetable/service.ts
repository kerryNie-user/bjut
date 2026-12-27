import { MissingCredentialsError } from "../../../src/domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import type { TimetableAdapter } from "./client.js";
import type { TimetableRepository } from "./repository.js";

export class TimetableService {
  private readonly pending = new Map<
    string,
    Promise<{ termCount: number; lessonCount: number }>
  >();
  constructor(
    private readonly repository: TimetableRepository,
    private readonly settings: SettingsRepository,
    private readonly credentials: Pick<CredentialStore, "read">,
    private readonly adapter: TimetableAdapter,
  ) {}
  sync(termCode?: string) {
    const key = termCode ?? "all";
    const existing = this.pending.get(key);
    if (existing) return existing;
    const operation = this.run(termCode).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, operation);
    return operation;
  }
  private async run(termCode?: string) {
    const username = this.settings.get("username");
    if (!username) throw new MissingCredentialsError();
    const password = await this.credentials.read(username);
    const result = await this.adapter.fetch(
      {
        username,
        password,
        baseUrl: this.settings.get("base_url") ?? "https://jwglxt.bjut.edu.cn/",
      },
      termCode,
      termCode ? undefined : this.repository.latestTerm(),
    );
    this.repository.save(result.schedules, termCode ? undefined : result.currentTerm);
    return {
      termCount: result.schedules.length,
      lessonCount: result.schedules.reduce(
        (sum, s) => sum + s.lessons.length,
        0,
      ),
    };
  }
}
