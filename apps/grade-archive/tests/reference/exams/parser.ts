import { load } from "cheerio";
import { z } from "zod";
import { AuthenticationError, ParserChangedError } from "../../../src/domain/errors.js";
import type { Exam } from "../../../src/domain/exams.js";
import { sortTermCodesNewestFirst } from "../../../src/domain/semester.js";
import { pageContainsLoginForm } from "../jwgl/parser.js";

function checkSession(text: string) {
  if (pageContainsLoginForm(text)) throw new AuthenticationError("查询考试安排时教务会话已失效，请重新同步。");
}

export function parseExamPage(html: string) {
  const $ = load(html);
  const year = $("#cx_xnm option[selected]").val();
  const semester = $("#cx_xqm option[selected]").val();
  if ($("#isXs").val() !== "true" || typeof year !== "string" || !/^20\d{2}$/.test(year)
    || (semester !== "3" && semester !== "12")) {
    checkSession(html);
    throw new ParserChangedError("无法识别学生考试查询页或当前学期");
  }
  const currentTerm = [year, Number(year) + 1, semester === "3" ? 1 : 2].join("-");
  const years = $("#cx_xnm option").map((_, element) => $(element).attr("value")).get();
  const semesters = $("#cx_xqm option").map((_, element) => $(element).attr("value")).get();
  const terms = years.filter(value => /^20\d{2}$/.test(value)).flatMap(value =>
    semesters.filter(code => code === "3" || code === "12")
      .map(code => [value, Number(value) + 1, code === "3" ? 1 : 2].join("-")),
  ).filter(code => code <= currentTerm);
  return { currentTerm, terms: sortTermCodesNewestFirst(terms) };
}

const field = z.union([z.string(), z.number()]).transform(value => String(value).trim());
const optionalField = field.nullish().transform(value => value ?? "");
const count = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(z.int().nonnegative());
const pageSchema = z.object({
  currentPage: count,
  totalCount: count,
  totalPage: count,
  items: z.array(z.object({
    xnm: field, xqm: field, xh: field, njmc: optionalField,
    kcmc: z.string().trim().min(1), kch: optionalField,
    kssj: optionalField, ksrq: optionalField,
    cdmc: optionalField, cdxqmc: optionalField, zwh: optionalField,
  })),
});

export function parseExamResults(text: string, username: string, term: string, page: number) {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    checkSession(text);
    throw new ParserChangedError("考试查询未返回 JSON");
  }
  const parsed = pageSchema.safeParse(payload);
  if (!parsed.success) throw new ParserChangedError("考试安排字段发生变化");
  const { items, totalPage, totalCount, currentPage } = parsed.data;
  if (currentPage !== page || (totalCount > 0 && (!items.length || totalPage < page || totalPage > totalCount))
    || (totalCount === 0 && (items.length > 0 || totalPage > 1))) {
    throw new ParserChangedError("考试安排分页信息异常");
  }
  const exams = items.map((row): Exam => {
    if (row.xh !== username || row.xnm !== term.slice(0, 4) || row.xqm !== (term.endsWith("-1") ? "3" : "12")) {
      throw new ParserChangedError("考试安排的账号或学期与请求不一致");
    }
    const time = row.ksrq && !row.kssj.includes(row.ksrq) ? (row.ksrq + " " + row.kssj).trim() : row.kssj;
    return {
      name: row.kcmc, courseCode: row.kch, time,
      location: row.cdmc, campus: row.cdxqmc, seat: row.zwh,
    };
  });
  return { exams, totalPage, totalCount, admissionYear: items[0]?.njmc };
}
