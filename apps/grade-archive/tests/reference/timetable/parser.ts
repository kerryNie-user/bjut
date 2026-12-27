import { createHash } from "node:crypto";
import { load } from "cheerio";
import { z } from "zod";
import {
  lessonSchema,
  shanghaiDate,
  type Lesson,
  type Period,
} from "../../../src/domain/timetable.js";
import { ParserChangedError, TimetableNotOpenError } from "../../../src/domain/errors.js";

export function parseWeeks(text: string): number[] {
  const normalized = text
    .replace(/\s|周/g, "")
    .replaceAll("（", "(")
    .replaceAll("）", ")");
  const weeks = new Set<number>();
  for (const part of normalized.split(/[,，、;]/)) {
    const match = /^(?:第)?(\d+)(?:-(\d+))?(?:\(([单双])\))?$/.exec(part);
    if (!match) throw new ParserChangedError(`无法解析课表周次：${text}`);
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]);
    if (start < 1 || end > 60 || end < start)
      throw new ParserChangedError(`课表周次范围无效：${text}`);
    for (let n = start; n <= end; n++)
      if (!match[3] || n % 2 === (match[3] === "单" ? 1 : 0)) weeks.add(n);
  }
  if (!weeks.size) throw new ParserChangedError(`课表周次为空：${text}`);
  return [...weeks].sort((a, b) => a - b);
}
const rowSchema = z.object({
  kcmc: z.string().min(1),
  jxb_id: z.string().optional(),
  kch: z.string().optional(),
  xm: z.string().optional(),
  jsxm: z.string().optional(),
  cdmc: z.string().optional(),
  xqmc: z.string().optional(),
  xqh_id: z.string().optional(),
  xqj: z.string().optional(),
  jcs: z.string().optional(),
  zcd: z.string().optional(),
  qsjsz: z.string().optional(),
  qtkcgs: z.string().optional(),
  sjkcgs: z.string().optional(),
  xkbz: z.string().optional(),
});
const payloadSchema = z.object({
  kbList: z.array(rowSchema),
  sjkList: z.array(rowSchema).default([]),
  jxhjkcList: z.array(rowSchema).default([]),
  xkkg: z.boolean(),
  jfckbkg: z.boolean(),
  xnxqsfkz: z.string().optional(),
});
export function parseLessons(payload: unknown): Lesson[] {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success)
    throw new ParserChangedError("教务课表响应结构发生变化", {
      cause: parsed.error,
    });
  const data = parsed.data;
  if (!data.jfckbkg) throw new ParserChangedError("教务系统限制课表查询，请检查缴费状态");
  if (data.xnxqsfkz === "true") throw new ParserChangedError("教务系统限制了该学期的课表查询");
  if (!data.xkkg) throw new TimetableNotOpenError();
  const result: Lesson[] = [];
  for (const [scheduled, rows] of [
    [true, data.kbList],
    [false, [...data.sjkList, ...data.jxhjkcList]],
  ] as const) {
    for (const row of rows) {
      const period = scheduled
        ? /^(\d+)(?:-(\d+))?$/.exec(row.jcs ?? "")
        : null;
      if (scheduled && !period)
        throw new ParserChangedError(`无法解析 ${row.kcmc} 的节次`);
      const weekText = row.zcd ?? row.qsjsz ?? "";
      const lesson = {
        name: row.kcmc,
        courseCode: row.kch ?? "",
        teacher: row.xm ?? row.jsxm ?? "",
        location: row.cdmc ?? "",
        campusId: row.xqh_id ?? "",
        campus: row.xqmc ?? "",
        day: scheduled ? Number(row.xqj) : null,
        startPeriod: period ? Number(period[1]) : null,
        endPeriod: period ? Number(period[2] ?? period[1]) : null,
        weeks: weekText ? parseWeeks(weekText) : [],
        weekText,
        note: row.xkbz ?? (!scheduled ? (row.qtkcgs ?? row.sjkcgs ?? "") : ""),
      };
      if (
        (scheduled && !lesson.weeks.length) ||
        (lesson.startPeriod !== null && lesson.endPeriod! < lesson.startPeriod)
      )
        throw new ParserChangedError(`课表时间无效：${row.kcmc}`);
      const key = createHash("sha256")
        .update(JSON.stringify(lesson))
        .digest("hex");
      const validated = lessonSchema.safeParse({ ...lesson, key });
      if (!validated.success)
        throw new ParserChangedError(`课表字段无效：${row.kcmc}`, {
          cause: validated.error,
        });
      result.push(validated.data);
    }
  }
  return [...new Map(result.map((l) => [l.key, l])).values()];
}
export function parseTimetablePage(html: string) {
  const $ = load(html);
  const year = Number($("#xnm option[selected]").attr("value"));
  const semesterCode = $("#xqm option[selected]").attr("value");
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !["3", "12"].includes(semesterCode ?? ""))
    throw new ParserChangedError("无法读取教务当前学期");
  const semester = semesterCode === "3" ? 1 : 2;
  return { year, semester, code: `${year}-${year + 1}-${semester}` };
}
// The timetable selector can still point to last semester while the school calendar has rolled over.
export function calendarTerm(html: string, today = shanghaiDate()): string | undefined {
  const $ = load(html);
  const candidates: string[] = [];
  for (const header of $("table thead").toArray()) {
    const text = $(header).text().replace(/\s/g, "");
    const match = /(20\d{2})-(20\d{2})学年([12])学期/.exec(text);
    if (!match || Number(match[2]) !== Number(match[1]) + 1) continue;
    const code = match.slice(1).join("-");
    const [start, end] = text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    if (start && end && start <= today && today <= end) return code;
    if (!start || start <= today) candidates.push(code);
  }
  return candidates.sort().at(-1);
}

export function parseCalendar(
  html: string,
  termCode: string,
): { startDate: string; maxWeek: number } | null {
  const $ = load(html);
  const [year, next, semester] = termCode.split("-");
  for (const table of $("table").toArray()) {
    if (
      !$(table)
        .find("thead")
        .text()
        .replace(/\s/g, "")
        .includes(`${year}-${next}学年${semester}学期`)
    )
      continue;
    const weeks = $(table)
      .find("thead tr")
      .last()
      .find("th")
      .map((_, e) => Number($(e).text()))
      .get();
    const index = weeks.indexOf(1);
    const startDate = $(table)
      .find("tbody tr")
      .first()
      .find("td")
      .eq(index)
      .attr("id");
    if (index < 0 || !startDate || !z.iso.date().safeParse(startDate).success)
      throw new ParserChangedError("无法读取校历第 1 周日期");
    return { startDate, maxWeek: Math.max(...weeks) };
  }
  return null;
}
export function parsePeriods(payload: unknown, campusId: string): Period[] {
  const parsed = z
    .array(
      z.object({
        jcmc: z.coerce.number().int().min(1).max(30),
        qssj: z.string().regex(/^\d{2}:\d{2}$/),
        jssj: z.string().regex(/^\d{2}:\d{2}$/),
      }),
    )
    .safeParse(payload);
  if (!parsed.success)
    throw new ParserChangedError("教务作息时间结构发生变化", {
      cause: parsed.error,
    });
  return parsed.data.map((p) => ({
    campusId,
    period: p.jcmc,
    startTime: p.qssj,
    endTime: p.jssj,
  }));
}
