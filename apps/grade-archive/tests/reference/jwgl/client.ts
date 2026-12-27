import { constants, createPublicKey, publicEncrypt } from "node:crypto";

import { z } from "zod";

import type { Course } from "../../../src/domain/course.js";
import { inclusionStatusForCategory } from "../../../src/domain/course-inclusion.js";
import { AppError, AuthenticationError, ParserChangedError, RemoteRequestError } from "../../../src/domain/errors.js";
import type { GradeSyncAdapter, SyncCredentials } from "../sync/sync-service.js";
import type { ExternalGrade } from "./parser.js";
import { LOGIN_CAPTCHA_MESSAGE, LOGIN_LOCKED_MESSAGE, loginFailureMessage, pageContainsLoginForm, parseGradePayload, parseLoginForm, type LoginForm } from "./parser.js";
import { createJwglTransport, type JwglTransport } from "./physical-transport.js";
import { queryRankings } from "./rankings.js";

interface PublicKeyParts {
  readonly modulus: string;
  readonly exponent: string;
}

const publicKeySchema = z.object({ modulus: z.string().min(1), exponent: z.string().min(1) });

interface GradeTerm {
  readonly yearCode: string;
  readonly semesterCode: string;
}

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

export class CookieSession {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly fetchImpl: JwglTransport["request"] = fetch) {}

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const baseHeaders = new Headers(init.headers);
    baseHeaders.set("user-agent", "Mozilla/5.0 GradeArchive/0.1");
    baseHeaders.set("accept", "text/html,application/json;q=0.9,*/*;q=0.8");
    let target = url;
    let method = init.method?.toUpperCase() ?? "GET";
    let body = init.body;

    for (let redirects = 0; ; redirects += 1) {
      const headers = new Headers(baseHeaders);
      if (this.cookies.size > 0) {
        headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
      }
      if (body === undefined) headers.delete("content-type");

      let response: Response;
      try {
        const requestInit: RequestInit = { ...init, method, headers, redirect: "manual" };
        if (body === undefined) delete requestInit.body;
        else requestInit.body = body;
        requestInit.signal ??= AbortSignal.timeout(20000);
        response = await this.fetchImpl(target, requestInit);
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

      const location = response.headers.get("location");
      if (location !== null && [301, 302, 303, 307, 308].includes(response.status)) {
        if (redirects >= 9) throw new RemoteRequestError("教务系统重定向次数过多");
        const next = new URL(location, target);
        if (next.origin !== new URL(target).origin) throw new RemoteRequestError("教务系统返回了跨域重定向");
        await response.body?.cancel();
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
          method = "GET";
          body = undefined;
        }
        target = next.href;
        continue;
      }

      if (!response.ok) throw new RemoteRequestError(`教务系统返回 HTTP ${response.status}`);
      return response;
    }
  }
}

function discoveredTerms(grades: readonly ExternalGrade[]): GradeTerm[] {
  const terms = new Map<string, GradeTerm>();
  for (const grade of grades) {
    const term = { yearCode: grade.yearCode, semesterCode: grade.semesterCode };
    terms.set(`${term.yearCode}:${term.semesterCode}`, term);
  }
  return [...terms.values()].sort(
    (left, right) =>
      left.yearCode.localeCompare(right.yearCode) || Number(left.semesterCode) - Number(right.semesterCode),
  );
}

function gradeIdentity(grade: ExternalGrade): string {
  return `${grade.yearCode}:${grade.semesterCode}:${grade.externalId}`;
}

async function checkLoginRestriction(session: CookieSession, baseUrl: string, username: string, policy: LoginForm["lockPolicy"]): Promise<void> {
  if (!policy) return;
  const response = await session.request(new URL("/xtgl/login_cxDlxgxx.html", baseUrl).href, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ yhm: username }),
  });
  let payload: unknown;
  try { payload = await response.json(); }
  catch (error) { throw new ParserChangedError("教务登录限制响应无法识别", { cause: error }); }
  if (payload === "0") throw new AuthenticationError("教务系统未找到该账号，请检查教务账号设置。");
  const [countValue, lastFailureValue] = typeof payload === "string" ? payload.split("_") : [];
  if (!countValue || !/^\d+$/.test(countValue)) throw new ParserChangedError("教务登录限制响应无法识别");
  const count = Number(countValue);
  if (!Number.isSafeInteger(count)) throw new ParserChangedError("教务登录限制响应无法识别");
  // The official client only needs a failure timestamp after the threshold.
  if (count < policy.threshold) return;
  const lastFailure = Number(lastFailureValue);
  if (!/^\d+$/.test(lastFailureValue ?? "") || !Number.isSafeInteger(lastFailure)) throw new ParserChangedError("教务登录限制响应无法识别");
  if (lastFailure + policy.minutes * 60_000 > Date.now()) {
    throw new AuthenticationError(LOGIN_LOCKED_MESSAGE);
  }
}

function assertSameGrades(summary: readonly ExternalGrade[], detailed: readonly ExternalGrade[]): void {
  const expected = new Set(summary.map(gradeIdentity));
  const actual = new Set(detailed.map(gradeIdentity));
  if (
    expected.size !== summary.length ||
    actual.size !== detailed.length ||
    expected.size !== actual.size ||
    [...expected].some((id) => !actual.has(id))
  ) {
    throw new ParserChangedError("逐学期成绩与汇总查询不一致");
  }
}

async function queryGrades(
  session: CookieSession,
  baseUrl: string,
  term?: GradeTerm,
): Promise<ExternalGrade[]> {
  const query = new URLSearchParams({
    xnm: term?.yearCode ?? "",
    xqm: term?.semesterCode ?? "",
    _search: "false",
    nd: String(Date.now()),
    "queryModel.showCount": "5000",
    "queryModel.currentPage": "1",
    "queryModel.sortName": "",
    "queryModel.sortOrder": "asc",
    time: "0",
  });
  const response = await session.request(
    new URL("/cjcx/cjcx_cxDgXscj.html?doType=query&gnmkdm=N305005", baseUrl).href,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: query,
    },
  );
  const responseText = await response.text();
  if (pageContainsLoginForm(responseText)) throw new AuthenticationError("教务会话在查询成绩前失效");
  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch (error) {
    throw new ParserChangedError("成绩接口没有返回 JSON", { cause: error });
  }
  return parseGradePayload(payload);
}

export class ZhengfangClient implements GradeSyncAdapter {
  constructor(
    private readonly transportFactory: (baseUrl: string) => Promise<JwglTransport> = createJwglTransport,
  ) {}

  async withSession<T>(credentials:SyncCredentials, operation:(session:CookieSession,baseUrl:string)=>Promise<T>):Promise<T> {
    const baseUrl = new URL(credentials.baseUrl).href;
    const transport = await this.transportFactory(baseUrl);
    try {
      const session = new CookieSession(transport.request);
      const loginPageUrl = new URL("/xtgl/login_slogin.html", baseUrl).href;
      // 仅首次读取登录页超时可以重试，避免重复提交密码。
      const loginPage = await session.request(loginPageUrl).catch((error: unknown) => {
        const cause = error instanceof RemoteRequestError && error.cause instanceof Error
          ? error.cause.cause : undefined;
        if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "UND_ERR_HEADERS_TIMEOUT")
          throw error;
        return session.request(loginPageUrl);
      });
      const loginHtml = await loginPage.text();
      const form = parseLoginForm(loginHtml, loginPage.url || loginPageUrl);
      const action = new URL(form.action);
      const origin = new URL(baseUrl);
      if (action.origin !== origin.origin) throw new ParserChangedError("教务登录表单返回了不同站点的提交地址");
      if (form.passwordEncryption === "plain" && (action.protocol !== "https:" || action.hostname !== "jwglxt.bjut.edu.cn")) {
        throw new ParserChangedError("教务密码原值提交仅允许 HTTPS 官方登录入口");
      }
      if (form.captchaRequired) throw new AuthenticationError(LOGIN_CAPTCHA_MESSAGE);
      await checkLoginRestriction(session, baseUrl, credentials.username, form.lockPolicy);

      let password = credentials.password;
      if (form.passwordEncryption === "rsa") {
        const keyResponse = await session.request(
          new URL(`/xtgl/login_getPublicKey.html?time=${Date.now()}`, baseUrl).href,
          { headers: { accept: "application/json" } },
        );
        const keyPayload: unknown = await keyResponse.json();
        const key = publicKeySchema.safeParse(keyPayload);
        if (!key.success) throw new ParserChangedError("登录公钥字段发生变化", { cause: key.error });
        password = encryptPassword(credentials.password, key.data);
      }

      const body = new URLSearchParams(form.hiddenFields);
      body.set(form.usernameField, credentials.username);
      body.delete(form.passwordField);
      for (let index = 0; index < form.passwordFieldCount; index++) body.append(form.passwordField, password);
      const login = await session.request(form.action, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const loginResult = await login.text();
      const failure = loginFailureMessage(loginResult);
      if (failure) throw new AuthenticationError(failure);
      return await operation(session,baseUrl);
    } finally {
      await transport.close();
    }
  }

  async fetchGrades(credentials: SyncCredentials) {
    return this.withSession(credentials, async (session,baseUrl) => {
      const summary = await queryGrades(session, baseUrl);
      const detailed: ExternalGrade[] = [];
      for (const term of discoveredTerms(summary)) {
        try {
          detailed.push(...await queryGrades(session, baseUrl, term));
        } catch (error) {
          if (error instanceof AppError) {
            throw new AppError(
              error.code,
              `查询 ${term.yearCode}-${term.semesterCode} 失败：${error.message}`,
              { cause: error },
            );
          }
          throw error;
        }
      }
      assertSameGrades(summary, detailed);

      const courses = detailed.map((grade) => {
        const inclusionStatus = inclusionStatusForCategory(grade.category);
        return {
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
          inclusionStatus,
          inclusionSource: "rule",
          source: "jwgl",
        } satisfies Course;
      });
      const rankings = await queryRankings(session, baseUrl, credentials.username);
      return { courses, rankings };
    });
  }
}
