import type { NetworkBilling } from "../../../src/domain/campus.js";
import { AppError, AuthenticationError } from "../../../src/domain/errors.js";
import { CookieSession } from "../jwgl/client.js";
import { parseDashboard, parseLogin, parseReservation } from "./parser.js";

const origin = "https://jfself.bjut.edu.cn";
const login = origin + "/Self/login/?302=LI";

function unavailable() {
  return new AppError("CAMPUS_UNAVAILABLE", "校园网自助服务暂时无法连接，请接入校园网后刷新。");
}

export class JfselfClient {
  constructor(private readonly transport: typeof fetch = fetch) {}

  async fetch(credentials: { username: string; password: string }): Promise<NetworkBilling> {
    let submitted = false;
    const session = new CookieSession(async (url, init) => {
      const target = new URL(url);
      const path = target.pathname.replace(/;jsessionid=[\w-]+$/i, "");
      if (target.origin !== origin || target.username || target.password) throw unavailable();
      if (init?.method === "POST") {
        if (path !== "/Self/login/verify" || submitted) throw unavailable();
        submitted = true;
      } else if (!/^\/Self\/(login|login\/randomCode|dashboard|service\/package)\/?$/.test(path)) {
        throw unavailable();
      }
      const headers = new Headers(init?.headers);
      headers.set("accept-language", "zh-CN,zh;q=0.9");
      return this.transport(url, { ...init, headers });
    });
    const signal = AbortSignal.timeout(15_000);
    const request = async (url: string, init?: RequestInit) => {
      try {
        return await (await session.request(url, { ...init, signal })).text();
      } catch {
        throw unavailable();
      }
    };
    const { path, fields } = parseLogin(await request(login));
    // The official login page initializes this session even while the challenge is hidden.
    // A visible challenge has already stopped parseLogin. Do not interpret the image.
    try {
      const image = await session.request(origin + "/Self/login/randomCode?t=" + Math.random(), {
        headers: { referer: login }, signal,
      });
      await image.body?.cancel();
    } catch {
      throw unavailable();
    }
    fields.set("account", credentials.username);
    fields.set("password", credentials.password);
    const dashboard = await request(origin + path, {
      method: "POST", headers: { origin, referer: login, "content-type": "application/x-www-form-urlencoded" },
      body: fields,
    });

    const result = parseDashboard(dashboard, credentials.username);
    let notice: string | undefined;
    if (!result.subscriptions) notice = "暂时无法读取当前套餐，请前往 JFSELF 查看。";
    else {
      try {
        const reservation = parseReservation(await request(origin + "/Self/service/package"));
        if (reservation) result.subscriptions.push(reservation);
      } catch (error) {
        if (!result.subscriptions.length) result.subscriptions = null;
        notice = error instanceof AuthenticationError ? "登录已过期，未能读取预约套餐。" : "暂时无法读取预约套餐，请稍后刷新。";
      }
    }
    if (result.balance === null && !result.subscriptions && !result.traffic) throw unavailable();
    return { source: "jfself", checkedAt: new Date().toISOString(), ...result, notice };
  }
}
