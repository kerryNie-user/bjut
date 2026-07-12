import { load } from "cheerio";
import { z } from "zod";

import { ParserChangedError } from "../../domain/errors.js";

export interface LoginForm {
  readonly action: string;
  readonly usernameField: string;
  readonly passwordField: string;
  readonly hiddenFields: Readonly<Record<string, string>>;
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
  const username = form.find("input[name='yhm'], input[type='text'][name]").first();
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

  return {
    action: new URL(action, baseUrl).href,
    usernameField,
    passwordField,
    hiddenFields,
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
  return $("form input[name='yhm']").length > 0 && $("form input[name='mm']").length > 0;
}
