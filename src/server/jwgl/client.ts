import { constants, createPublicKey, publicEncrypt } from "node:crypto";

import { z } from "zod";

import type { Course } from "../../domain/course.js";
import { AuthenticationError, ParserChangedError, RemoteRequestError } from "../../domain/errors.js";
import type { GradeSyncAdapter, SyncCredentials } from "../sync/sync-service.js";
import { pageContainsLoginForm, parseGradePayload, parseLoginForm } from "./parser.js";

interface PublicKeyParts {
  readonly modulus: string;
  readonly exponent: string;
}

const publicKeySchema = z.object({ modulus: z.string().min(1), exponent: z.string().min(1) });

function base64Url(value: string): string {
  return value.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function encryptPassword(password: string, parts: PublicKeyParts): string {
  const key = createPublicKey({
    key: { kty: "RSA", n: base64Url(parts.modulus), e: base64Url(parts.exponent) },
    format: "jwk",
  });
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(password, "utf8"),
  ).toString("base64");
}

class CookieSession {
  private readonly cookies = new Map<string, string>();

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("user-agent", "Mozilla/5.0 GradeArchive/0.1");
    headers.set("accept", "text/html,application/json;q=0.9,*/*;q=0.8");
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers, redirect: "follow" });
    } catch (error) {
      throw new RemoteRequestError(`无法访问教务系统：${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";", 1);
      const separator = pair?.indexOf("=") ?? -1;
      if (pair !== undefined && separator > 0) {
        this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
    }
    if (!response.ok) {
      throw new RemoteRequestError(`教务系统返回 HTTP ${response.status}`);
    }
    return response;
  }
}

export class ZhengfangClient implements GradeSyncAdapter {
  async fetchGrades(credentials: SyncCredentials): Promise<readonly Course[]> {
    const baseUrl = new URL(credentials.baseUrl).href;
    const session = new CookieSession();
    const loginPage = await session.request(new URL("/xtgl/login_slogin.html", baseUrl).href);
    const loginHtml = await loginPage.text();
    const form = parseLoginForm(loginHtml, baseUrl);

    const keyResponse = await session.request(
      new URL(`/xtgl/login_getPublicKey.html?time=${Date.now()}`, baseUrl).href,
      { headers: { accept: "application/json" } },
    );
    const keyPayload: unknown = await keyResponse.json();
    const key = publicKeySchema.safeParse(keyPayload);
    if (!key.success) throw new ParserChangedError("登录公钥字段发生变化", { cause: key.error });

    const body = new URLSearchParams(form.hiddenFields);
    body.set(form.usernameField, credentials.username);
    body.set(form.passwordField, encryptPassword(credentials.password, key.data));
    const login = await session.request(form.action, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const loginResult = await login.text();
    if (pageContainsLoginForm(loginResult)) {
      throw new AuthenticationError("教务系统登录失败，请检查账号或密码");
    }

    const query = new URLSearchParams({
      xnm: "",
      xqm: "",
      _search: "false",
      nd: String(Date.now()),
      "queryModel.showCount": "5000",
      "queryModel.currentPage": "1",
      "queryModel.sortName": "",
      "queryModel.sortOrder": "asc",
      time: "0",
    });
    const gradeResponse = await session.request(
      new URL("/cjcx/cjcx_cxDgXscj.html?doType=query&gnmkdm=N305005", baseUrl).href,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: query,
      },
    );
    const responseText = await gradeResponse.text();
    if (pageContainsLoginForm(responseText)) throw new AuthenticationError("教务会话在查询成绩前失效");
    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch (error) {
      throw new ParserChangedError("成绩接口没有返回 JSON", { cause: error });
    }

    return parseGradePayload(payload).map((grade) => ({
      id: `jwgl:${grade.termCode}:${grade.externalId}`,
      externalId: `${grade.termCode}:${grade.externalId}`,
      courseCode: grade.courseCode,
      name: grade.name,
      termCode: grade.termCode,
      termName: grade.termName,
      scoreNumeric: grade.scoreNumeric,
      scoreText: grade.scoreText,
      credits: grade.credits,
      category: grade.category,
      inclusionStatus: "pending",
      inclusionSource: "rule",
      source: "jwgl",
    } satisfies Course));
  }
}
