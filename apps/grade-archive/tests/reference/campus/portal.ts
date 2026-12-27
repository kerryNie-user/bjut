import { load } from "cheerio";
import { z } from "zod";
import { AppError, AuthenticationError } from "../../../src/domain/errors.js";
import type { Inbox, MailOverview } from "../../../src/domain/campus.js";
import { readMessage } from "./message.js";

const portal = "https://my.bjut.edu.cn";
const cas = "https://cas.bjut.edu.cn";
const mail = "https://mail.bjut.edu.cn";
const callbackPath = "/common/actionCasLogin";
const entry = portal + callbackPath + "?redirect_url=" + encodeURIComponent(portal + "/");

export type CampusCredentials = { username: string; password: string };
export type Portal = Pick<MyPortal, "mail" | "message" | "balance" | "mailboxLink">;
export type PortalLogin = (credentials: CampusCredentials) => Promise<Portal>;

function unavailable(message = "MY 门户暂时无法连接，请确认已接入校园网后重试。") {
  return new AppError("CAMPUS_UNAVAILABLE", message);
}
function invalidData() {
  return unavailable("MY 门户返回的数据不完整，请刷新或打开门户查看。");
}

function nextLocation(response: Response): URL {
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) throw invalidData();
  try { return new URL(location, response.url || portal); }
  catch { throw invalidData(); }
}

// Each host has its own session. A redirect is never allowed to forward the login form.
class Session {
  private readonly cookies = new Map<string, string>();
  constructor(private readonly origin: string, private readonly transport: typeof fetch) {}

  async request(url: URL, init: RequestInit = {}) {
    if (url.origin !== this.origin || url.username || url.password) throw invalidData();
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies.values()].join("; "));
    headers.set("accept-language", "zh-CN,zh;q=0.9");
    const response = await this.transport(url, {
      ...init, redirect: "manual", signal: AbortSignal.timeout(10_000), headers,
    }).catch(() => { throw unavailable(); });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? "";
      const key = pair.slice(0, pair.indexOf("="));
      if (key && pair.includes("=")) this.cookies.set(key, pair);
    }
    return response;
  }
}

const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().nonnegative());
const mailboxList = z.array(z.object({
  id: z.union([z.number().int(), z.string().min(1)]).transform(String),
  email: z.string().trim().min(1),
  total: count,
  loginurl: z.string().nullish(),
}));
const messageList = z.object({
  code: z.literal("S_OK"),
  total: count,
  var: z.array(z.object({
    id: z.string().min(1).max(256),
    from: z.string().nullish(),
    sender: z.string().nullish(),
    subject: z.string().nullish(),
    receivedDate: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/),
    flags: z.object({ read: z.boolean().optional() }).optional(),
    summary: z.string().nullish(),
  })),
});

export function trustedMailboxLink(value?: string | null): URL {
  const invalid = () => unavailable("MY 未返回有效的邮箱入口，请到门户检查绑定状态。");
  let result: URL;
  try { result = new URL(value ?? ""); } catch { throw invalid(); }
  if (result.origin !== mail || result.pathname !== "/coremail/main.jsp" ||
      result.username || result.password || result.hash || !result.searchParams.get("sid") ||
      [...result.searchParams.keys()].length !== 1) throw invalid();
  return result;
}

export class MyPortal {
  private readonly session: Session;

  private constructor(private readonly transport: typeof fetch) {
    this.session = new Session(portal, transport);
  }

  static async login({ username, password }: CampusCredentials, transport: typeof fetch = fetch) {
    const client = new MyPortal(transport);
    const auth = new Session(cas, transport);
    const target = nextLocation(await client.session.request(new URL(entry)));
    const service = target.searchParams.get("service");
    if (target.origin !== cas || target.pathname !== "/login" ||
        service !== portal + callbackPath + "?redirect_url=" + portal + "/") throw invalidData();

    const loginPage = await auth.request(target);
    if (!loginPage.ok) throw unavailable();
    const html = await loginPage.text();
    const form = load(html)("#loginForm");
    if (/["']?captcha["']?\s*:\s*true/.test(html) || form.find("input[name=captcha]").length) {
      throw new AuthenticationError("统一认证需要验证码，请先在 MY 门户完成验证。");
    }
    const execution = form.find("input[name=execution]").val();
    if (typeof execution !== "string" || !execution) throw invalidData();

    const result = await auth.request(target, {
      method: "POST", headers: { origin: cas, referer: target.href },
      body: new URLSearchParams({ username, password, submit: "LOGIN", type: "username_password", execution, _eventId: "submit" }),
    });
    if (result.status >= 500) throw unavailable();
    if (result.status !== 302) {
      throw new AuthenticationError("统一认证未通过，请检查教务凭据或前往 MY 门户完成验证。");
    }
    const callback = nextLocation(result);
    if (callback.origin !== portal || callback.pathname !== callbackPath || !callback.searchParams.get("ticket")) {
      throw new AuthenticationError("请先在 MY 门户完成统一身份认证。");
    }
    const loggedIn = await client.session.request(callback);
    if (loggedIn.status !== 302 || nextLocation(loggedIn).origin !== portal) throw invalidData();
    return client;
  }

  private async data<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const response = await this.session.request(new URL(path, portal), {
      headers: { "x-requested-with": "XMLHttpRequest", referer: portal + "/page/site/index" },
    });
    const parsed = z.object({ e: z.literal(0), d: schema }).safeParse(await response.json().catch(() => null));
    if (!response.ok || !parsed.success) throw invalidData();
    return parsed.data.d;
  }

  async balance() {
    const account = await this.data("/site/get_dr_price", z.object({ balance: z.number() }));
    return account.balance;
  }

  private async mailboxes() {
    return this.data("/site/sel_bind_mailbox_list", mailboxList);
  }

  async mailboxLink(id: string) {
    const mailbox = (await this.mailboxes()).find(item => item.id === id);
    return trustedMailboxLink(mailbox?.loginurl);
  }

  async message(mailboxId: string, messageId: string, unread = false) {
    const link = await this.mailboxLink(mailboxId);
    return readMessage(link, messageId, this.transport, unread);
  }

  async mail(): Promise<MailOverview> {
    const boxes = await this.mailboxes();
    const mailboxes = await Promise.all(boxes.map(async box => {
      const item = { id: box.id, address: box.email, unread: box.total };
      try {
        const inbox = await this.inbox(trustedMailboxLink(box.loginurl));
        return { ...item, inbox };
      } catch {
        return { ...item, notice: "暂时无法读取最近来信，可进入邮箱查看。" };
      }
    }));
    return { checkedAt: new Date().toISOString(), unread: boxes.reduce((n, b) => n + b.total, 0), mailboxes };
  }

  private async inbox(login: URL): Promise<Inbox> {
    const url = new URL("/coremail/s/json", mail);
    url.search = login.search;
    url.searchParams.set("func", "mbox:listMessages");
    const response = await this.transport(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/json;charset=UTF-8", origin: mail, referer: mail + "/coremail/" },
      body: JSON.stringify({
        fid: 1, start: 0, limit: 20, order: "receivedDate", desc: true,
        returnTotal: true, returnTag: false, summaryWindowSize: 20,
      }),
    });
    if (!response.ok) throw unavailable();
    const result = messageList.parse(await response.json());
    return {
      total: result.total,
      messages: result.var.map(message => ({
        id: message.id,
        from: message.from?.trim() || message.sender || "未知发件人",
        subject: message.subject?.trim() || "（无主题）",
        receivedAt: message.receivedDate.replace(" ", "T") + "+08:00",
        unread: !message.flags?.read,
        ...(message.summary?.trim() ? { summary: message.summary.trim().slice(0, 300) } : {}),
      })),
    };
  }
}
