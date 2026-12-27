import { load } from "cheerio";
import { z } from "zod";

import { ParserChangedError } from "../../../src/domain/errors.js";

export interface LoginForm {
  readonly action: string;
  readonly usernameField: string;
  readonly passwordField: string;
  readonly hiddenFields: Readonly<Record<string, string>>;
  readonly passwordEncryption: "plain" | "rsa";
  readonly passwordFieldCount: number;
  readonly captchaRequired: boolean;
  readonly lockPolicy?: { readonly threshold: number; readonly minutes: number };
}

export interface ExternalGrade {
  readonly externalId: string;
  readonly yearCode: string;
  readonly semesterCode: string;
  readonly courseCode: string;
  readonly name: string;
  readonly termCode: string;
  readonly termName: string;
  readonly scoreNumeric: number | null;
  readonly scoreText: string;
  readonly credits: number;
  readonly category: string | null;
}

const stringValue = z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1));
const gradeItemSchema = z.object({
  jxb_id: stringValue,
  xnm: stringValue,
  xqm: stringValue,
  kch: stringValue,
  kcmc: stringValue,
  cj: stringValue,
  xf: stringValue,
  kcxzmc: z.union([z.string(), z.number()]).transform(String).optional(),
});
const gradePayloadSchema = z.object({ items: z.array(gradeItemSchema) });

export function parseLoginForm(html: string, baseUrl: string): LoginForm {
  const $ = load(html);
  const password = $("form input[type='password'][name]").first();
  const form = password.closest("form");
  const namedUsername = form.find("input[name='yhm']").first();
  const username = namedUsername.length ? namedUsername : form.find("input[type='text'][name]").first();
  const action = form.attr("action");
  const usernameField = username.attr("name");
  const passwordField = password.attr("name");
  if (form.length === 0 || action === undefined || usernameField === undefined || passwordField === undefined) {
    throw new ParserChangedError("登录表单字段发生变化");
  }

  const hiddenFields: Record<string, string> = {};
  form.find("input[type='hidden'][name]").each((_index, element) => {
    const input = $(element);
    const name = input.attr("name");
    if (name !== undefined) hiddenFields[name] = input.attr("value") ?? "";
  });

  // Zhengfang's login.js reads these global inputs outside the login form.
  const setting = (name: string) => $(`#${name}`).attr("value") ?? $(`input[name='${name}']`).attr("value");
  let lockPolicy: LoginForm["lockPolicy"];
  if (setting("mmsrddcshkzfs") === "1") {
    const threshold = Number(setting("yzcskz"));
    const minutes = Number(setting("dlsbsdsj"));
    if (!Number.isInteger(threshold) || threshold <= 0 || !Number.isFinite(minutes) || minutes <= 0) {
      throw new ParserChangedError("教务登录限制配置无法识别");
    }
    lockPolicy = { threshold, minutes };
  }
  const captchaRequired = form.find("input[required]:not([disabled])").toArray().some(element => {
    const input = $(element);
    if (!/yzm|captcha|verifycode/i.test(`${input.attr("name") ?? ""} ${input.attr("id") ?? ""}`)) return false;
    return !input.add(input.parents()).toArray().some(parent => {
      const node = $(parent);
      return node.attr("hidden") !== undefined || node.attr("type") === "hidden"
        || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(node.attr("style") ?? "");
    });
  });

  return {
    action: new URL(action, baseUrl).href,
    usernameField,
    passwordField,
    hiddenFields,
    passwordEncryption: setting("mmsfjm") === "0" ? "plain" : "rsa",
    passwordFieldCount: form.find("input[name]:not([disabled])").toArray().filter(element => $(element).attr("name") === passwordField).length,
    captchaRequired,
    ...(lockPolicy ? { lockPolicy } : {}),
  };
}

function termCode(year: string, semester: string): string {
  const startYear = Number(year);
  if (!Number.isInteger(startYear)) throw new ParserChangedError(`无法识别学年 ${year}`);
  const sequence = semester === "3" ? "1" : semester === "12" ? "2" : null;
  if (sequence === null) throw new ParserChangedError(`无法识别学期代码 ${semester}`);
  return `${startYear}-${startYear + 1}-${sequence}`;
}

export function parseGradePayload(payload: unknown): ExternalGrade[] {
  const parsed = gradePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ParserChangedError("成绩响应字段发生变化", { cause: parsed.error });
  }

  return parsed.data.items.map((item) => {
    const credits = Number(item.xf);
    if (!Number.isFinite(credits) || credits <= 0) {
      throw new ParserChangedError(`课程 ${item.kcmc} 的学分无效`);
    }
    const numeric = Number(item.cj);
    const code = termCode(item.xnm, item.xqm);
    return {
      externalId: item.jxb_id,
      yearCode: item.xnm,
      semesterCode: item.xqm,
      courseCode: item.kch,
      name: item.kcmc,
      termCode: code,
      termName: code,
      scoreNumeric: Number.isFinite(numeric) ? numeric : null,
      scoreText: item.cj,
      credits,
      category: item.kcxzmc?.trim() || null,
    };
  });
}

export function pageContainsLoginForm(html: string): boolean {
  const $ = load(html);
  return $("form").toArray().some(element => {
    const form = $(element);
    return form.find("input[name='yhm']").length > 0 && form.find("input[type='password'][name='mm']").length > 0;
  });
}

export const LOGIN_CAPTCHA_MESSAGE = "教务系统要求验证码，请先在教务网站完成验证。";
export const LOGIN_LOCKED_MESSAGE = "教务账号已被暂时锁定，请稍后再试。";

export function loginFailureMessage(html: string): string | null {
  const $ = load(html);
  const hint = $("#tips").text().trim();
  // Never echo arbitrary remote text: a server message may contain an account.
  if (/锁定|锁住|冻结|失败次数|尝试次数|次数过多/.test(hint)) return LOGIN_LOCKED_MESSAGE;
  if (/验证码|验证图片|captcha/i.test(hint)) return LOGIN_CAPTCHA_MESSAGE;
  if (/(?:用户名|账号|密码).*(?:不正确|错误|不存在|不匹配)/.test(hint)) return "教务系统明确拒绝了账号或密码，请检查教务账号设置。";
  return pageContainsLoginForm(html) ? "教务系统未建立登录会话，请稍后重试。" : null;
}
