import { randomBytes } from "node:crypto";
import { withReadMessage, mailMessageSchema, mailOverviewSchema, networkBillingSchema, type MailOverview, type NetworkBilling } from "../../../src/domain/campus.js";
import { AppError, AuthenticationError, MissingCredentialsError, RequestRejectedError } from "../../../src/domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import { MyPortal, trustedMailboxLink, type CampusCredentials, type Portal, type PortalLogin } from "./portal.js";

export interface BillingClient {
  fetch(credentials: CampusCredentials): Promise<NetworkBilling>;
}

// In-memory only. Coalesce simultaneous React loads and expire even if the user leaves the page.
class Temporary<T> {
  private task?: Promise<T>;
  private timer?: NodeJS.Timeout;

  get(load: () => Promise<T>, ttl: number, refresh = false) {
    if (this.task && (!refresh || !this.timer)) return this.task;
    this.clear();
    const task = load().then(value => {
      if (task === this.task) this.timer = setTimeout(() => this.clear(), ttl).unref();
      return value;
    }, error => {
      if (task === this.task) this.clear();
      throw error;
    });
    this.task = task;
    return task;
  }

  clear() {
    clearTimeout(this.timer);
    delete this.timer;
    delete this.task;
  }
}

export class CampusService {
  private readonly portal = new Temporary<Portal>();
  private readonly inbox = new Temporary<MailOverview>();
  private readonly billing = new Temporary<NetworkBilling>();
  private readonly links = new Map<string, { target: string; timer: NodeJS.Timeout }>();
  private account = "";
  private generation = 0;

  constructor(
    private readonly settings: Pick<SettingsRepository, "get">,
    private readonly credentials: Pick<CredentialStore, "read">,
    private readonly billingClient: BillingClient,
    private readonly login: PortalLogin = MyPortal.login,
  ) {}

  clear() {
    ++this.generation;
    this.account = "";
    this.portal.clear();
    this.inbox.clear();
    this.billing.clear();
    for (const entry of this.links.values()) clearTimeout(entry.timer);
    this.links.clear();
  }

  private async forAccount<T>(run: (credentials: () => Promise<CampusCredentials>) => Promise<T>): Promise<T> {
    const username = this.settings.get("username");
    if (this.account !== username) this.clear();
    if (!username) throw new MissingCredentialsError();
    this.account = username;
    const generation = this.generation;
    const check = () => {
      if (this.generation !== generation || this.settings.get("username") !== username) throw new MissingCredentialsError();
    };
    const read = async () => {
      check();
      const password = await this.credentials.read(username).catch(() => { throw new MissingCredentialsError(); });
      check();
      if (!password) throw new MissingCredentialsError();
      return { username, password };
    };
    try {
      const result = await run(read);
      check();
      return result;
    } catch (error) {
      if (error instanceof MissingCredentialsError || error instanceof AuthenticationError || error instanceof RequestRejectedError ||
          (error instanceof AppError && error.code === "CAMPUS_UNAVAILABLE")) throw error;
      throw new AppError("CAMPUS_UNAVAILABLE", "校园服务暂时不可用，请确认校园网连接后刷新。");
    }
  }

  private async withPortal<T>(read: () => Promise<CampusCredentials>, run: (client: Portal) => Promise<T>) {
    const client = await this.portal.get(async () => this.login(await read()), 5 * 60_000);
    try {
      return await run(client);
    } catch (error) {
      this.portal.clear();
      throw error;
    }
  }

  mail(refresh: boolean) {
    return this.forAccount(read => this.inbox.get(async () => {
      const result = await this.withPortal(read, client => client.mail());
      return mailOverviewSchema.parse(result);
    }, 60_000, refresh));
  }

  message(mailboxId: string, messageId: string) {
    return this.forAccount(async read => {
      const overview = await this.mail(false);
      const box = overview.mailboxes.find(item => item.id === mailboxId);
      const selected = box?.inbox?.messages.find(message => message.id === messageId);
      if (!selected) {
        throw new RequestRejectedError("INVALID_REQUEST", "邮件列表已变化，请刷新邮箱后重试。");
      }
      const body = mailMessageSchema.parse(await this.withPortal(read,
        client => client.message(mailboxId, messageId, selected.unread)));
      if (body.readSynced) Object.assign(overview, withReadMessage(overview, mailboxId, messageId));
      return body;
    });
  }

  network(refresh: boolean) {
    return this.forAccount(read => this.billing.get(async () => {
      const credentials = await read();
      let partial: NetworkBilling | undefined;
      let notice = "暂时无法从 JFSELF 读取已订购项目，请稍后刷新或前往自助服务查看。";
      try {
        const bill = networkBillingSchema.parse(await this.billingClient.fetch(credentials));
        if (bill.balance !== null) return bill;
        partial = bill;
      } catch (error) {
        if (error instanceof AuthenticationError) notice = "JFSELF 登录未通过，请前往自助服务完成验证后再查询订购项目。";
      }
      try {
        const balance = await this.withPortal(read, client => client.balance());
        return networkBillingSchema.parse({
          checkedAt: new Date().toISOString(), source: "my", balance,
          traffic: partial?.traffic,
          subscriptions: partial?.subscriptions ?? null, notice: partial?.notice ?? (partial?.subscriptions ? undefined : notice),
        });
      } catch (error) {
        if (partial?.subscriptions || partial?.traffic) return partial;
        throw error;
      }
    }, 60_000, refresh));
  }

  async prepareMailbox(id: string) {
    const target = await this.forAccount(read =>
      this.withPortal(read, client => client.mailboxLink(id)));
    const key = randomBytes(24).toString("base64url");
    this.links.set(key, {
      target: trustedMailboxLink(target.href).href,
      timer: setTimeout(() => this.links.delete(key), 30_000).unref(),
    });
    return "/api/mail/launch/" + key;
  }

  consumeMailbox(key: string): string | null {
    const entry = this.links.get(key);
    if (!entry) return null;
    this.links.delete(key);
    clearTimeout(entry.timer);
    return this.account && this.settings.get("username") === this.account ? entry.target : null;
  }
}
