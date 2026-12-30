import { z } from "zod";
import { shanghaiDate, termCodeSchema, weekDate } from "../domain/timetable";
import { pageCache } from "./page-cache";

const choice = z.object({ value: z.string(), label: z.string() });
const campus = choice.extend({ buildings: z.array(choice), periods: z.array(z.string()).max(24) });
export const catalog = z.object({
  term: termCodeSchema, start: z.iso.date(), end: z.iso.date(),
  campus: z.string(), type: z.string(), campuses: z.array(campus).nonempty(), types: z.array(choice),
}).refine(v => v.end >= v.start && Date.parse(v.end) - Date.parse(v.start) < 217 * 86400000);
export const room = z.object({
  id: z.string().min(1), name: z.string().min(1), kind: z.string(),
  building: z.string().default(""), seats: z.number().nullable(),
});
// 旧版保存的空闲结果、教室目录和上次选择也可能带有授课说明。
function physicalRoom(item: z.infer<typeof room>) {
  const text = item.name.trim().replace(/^[（(]|[）)]$/g, "").trim();
  return text !== "同步远程教学" && text !== "由任课教师安排" && !text.startsWith("具体上课安排须登录日新学堂");
}
export const rooms = z.object({ rooms: z.array(room).transform(items => items.filter(physicalRoom)) });
const masks = z.array(z.int().min(0).max(0xffffff).nullable()).min(1).max(7);
export const schedule = z.object({ date: z.iso.date(), id: z.string(), days: masks, available: masks })
  .refine(s => s.days.length === s.available.length &&
    s.days.every((busy, i) => !((busy ?? 0) & (s.available[i] ?? 0))));
const query = z.object({
  term: termCodeSchema, campus: z.string(), building: z.string(), kind: z.string(),
  date: z.iso.date(), endDate: z.iso.date(), first: z.int().positive(), last: z.int().positive(),
});
export type Catalog = z.infer<typeof catalog>;
export type Campus = z.infer<typeof campus>;
export type Room = z.infer<typeof room>;
export type Query = z.infer<typeof query>;
export const viewCache = pageCache("room-view", z.object({
  day: z.iso.date(), query, byRoom: z.boolean(), campus: z.string(), roomBuilding: z.string().default(""),
  selected: room.nullable().transform(item => item && physicalRoom(item) ? item : null), week: z.int().nonnegative(),
}));

export const countPeriods = (site: Campus) => site.periods.length || 12;
export const weekOf = (options: Catalog, date: string) =>
  Math.floor((Date.parse(date) - Date.parse(options.start)) / 604800000) + 1;

export function initialQuery(options: Catalog, now = new Date()): Query {
  const today = shanghaiDate(now);
  const site = options.campuses.find(c => c.value === options.campus) ?? options.campuses[0]!;
  const next = site.periods.findIndex(t => Date.parse(today + "T" + t.slice(-5) + ":00+08:00") > now.getTime());
  const afterHours = site.periods.length > 0 && next < 0 && today < options.end;
  const date = today < options.start ? options.start : today > options.end ? options.end :
    afterHours ? weekDate(today, 1, 2) : today;
  const first = date === today && next > 0 ? next + 1 : 1;
  return { term: options.term, campus: site.value, building: "", kind: options.type,
    date, endDate: date, first, last: Math.min(countPeriods(site), first + first % 2) };
}

export function initialView(options: Catalog, now = new Date()) {
  const day = shanghaiDate(now);
  const saved = viewCache.read();
  if (saved && saved.day === day && saved.query.term === options.term) {
    const q = saved.query;
    const site = options.campuses.find(c => c.value === q.campus);
    if (site && options.campuses.some(c => c.value === saved.campus) &&
      (!q.building || site.buildings.some(b => b.value === q.building)) &&
      (!q.kind || options.types.some(k => k.value === q.kind)) &&
      q.date >= options.start && q.endDate <= options.end && q.endDate >= q.date &&
      Math.max(q.first, q.last) <= countPeriods(site) && (q.date !== q.endDate || q.first <= q.last) &&
      saved.week <= weekOf(options, options.end)) return saved;
  }
  const query = initialQuery(options, now);
  return { day, query, campus: query.campus, roomBuilding: "", byRoom: false, selected: null, week: weekOf(options, query.date) };
}

// Return only slots positively confirmed by a matching free-room search.
export function confirmedFree(q: Query, date: string, period: number) {
  return date >= q.date && date <= q.endDate && (date !== q.date || period >= q.first)
    && (date !== q.endDate || period <= q.last);
}
