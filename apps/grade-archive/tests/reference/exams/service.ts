import { MissingCredentialsError } from "../../../src/domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import type { ExamAdapter } from "./client.js";
import type { ExamRepository } from "./repository.js";

export class ExamService {
  private readonly pending = new Map<string, Promise<{ termCode: string; examCount: number }>>();

  constructor(
    private readonly repository: ExamRepository,
    private readonly settings: SettingsRepository,
    private readonly credentials: Pick<CredentialStore, "read">,
    private readonly adapter: ExamAdapter,
  ) {}

  view(term?: string) {
    return this.repository.view(this.settings.get("username") ?? "", term);
  }

  sync(term?: string) {
    const username = this.settings.get("username");
    if (!username) throw new MissingCredentialsError();
    const key = JSON.stringify([username, term]);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const operation = this.run(username, term).finally(() => this.pending.delete(key));
    this.pending.set(key, operation);
    return operation;
  }

  private async run(username: string, term?: string) {
    const baseUrl = this.settings.get("base_url") ?? "https://jwglxt.bjut.edu.cn/";
    const password = await this.credentials.read(username);
    const result = await this.adapter.fetch({ username, password, baseUrl }, term);
    this.repository.save(username, result);
    return { termCode: result.termCode, examCount: result.exams.length };
  }
}
