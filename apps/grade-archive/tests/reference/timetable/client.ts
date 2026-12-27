import { z } from "zod";
import {
  ParserChangedError,
  RemoteRequestError,
  TimetableNotOpenError,
} from "../../../src/domain/errors.js";
import { sortTermCodesNewestFirst } from "../../../src/domain/semester.js";
import type { TimetableData } from "../../../src/domain/timetable.js";
import { ZhengfangClient } from "../jwgl/client.js";
import type { SyncCredentials } from "../sync/sync-service.js";
import {
  calendarTerm,
  parseCalendar,
  parseLessons,
  parsePeriods,
  parseTimetablePage,
} from "./parser.js";

export interface TimetableAdapter {
  fetch(
    credentials: SyncCredentials,
    termCode?: string,
    latestCached?: string,
  ): Promise<{ currentTerm: string; schedules: TimetableData[] }>;
}
export class ZhengfangTimetableClient implements TimetableAdapter {
  constructor(
    private readonly client: Pick<
      ZhengfangClient,
      "withSession"
    > = new ZhengfangClient(),
  ) {}
  fetch(credentials: SyncCredentials, termCode?: string, latestCached?: string) {
    return this.client.withSession(credentials, async (session, base) => {
      const indexUrl = new URL("/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151", base).href;
      const queryHeaders = {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest",
        referer: indexUrl,
      };
      let calendarHtml = "";
      try {
        const response = await session.request(new URL("/xtgl/index_cxAreaFive.html", base).href);
        calendarHtml = await response.text();
      } catch (error) {
        if (!(error instanceof RemoteRequestError)) throw error;
      }

      // 指定学期直接查询，页面默认值和入学年份只用于发现学期。
      const candidates = new Set<string>();
      if (termCode) {
        candidates.add(termCode);
      } else {
        const calendarCode = calendarTerm(calendarHtml);
        if (calendarCode) candidates.add(calendarCode);
        if (latestCached) candidates.add(latestCached);
        try {
          const page = await session.request(indexUrl);
          candidates.add(parseTimetablePage(await page.text()).code);
        } catch (error) {
          if (!candidates.size || !(error instanceof ParserChangedError || error instanceof RemoteRequestError)) throw error;
        }
      }
      const [first] = sortTermCodesNewestFirst([...candidates]);
      if (!first) throw new ParserChangedError("无法确定课表学期");

      const query = async (year: number, semester: number) => {
        const body = new URLSearchParams({
          xnm: String(year),
          xqm: semester === 1 ? "3" : "12",
          kzlx: "ck",
          xsdm: "",
          kclbdm: "",
          kclxdm: "",
        });
        const response = await session.request(
          new URL("/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151", base).href,
          {
            method: "POST",
            body,
            headers: queryHeaders,
          },
        );
        const payload: unknown = await response.json();
        const identity = z
          .object({
            xsxx: z.object({
              XNM: z.coerce.number(),
              XQM: z.string(),
              NJDM_ID: z.coerce.number().int().min(2000).optional().catch(undefined),
            }),
          })
          .safeParse(payload);
        if (
          !identity.success ||
          identity.data.xsxx.XNM !== year ||
          identity.data.xsxx.XQM !== (semester === 1 ? "3" : "12")
        )
          throw new ParserChangedError("课表返回学期与请求不一致");
        return { payload, admissionYear: identity.data.xsxx.NJDM_ID };
      };
      const firstYear = Number(first.slice(0, 4));
      const firstSemester = Number(first.at(-1));
      const initial = await query(firstYear, firstSemester);
      if (!termCode && initial.admissionYear) {
        for (let year = firstYear; year >= initial.admissionYear; year--) {
          for (const semester of [2, 1]) {
            if (year === firstYear && semester >= firstSemester) continue;
            candidates.add(`${year}-${year + 1}-${semester}`);
          }
        }
      }
      const schedules: TimetableData[] = [];
      for (const code of sortTermCodesNewestFirst([...candidates])) {
        const term = { code, year: Number(code.slice(0, 4)), semester: Number(code.at(-1)) };
        const raw = term.code === first ? initial : await query(term.year, term.semester);
        let lessons;
        try {
          lessons = parseLessons(raw.payload);
        } catch (error) {
          if (!(error instanceof TimetableNotOpenError) || term.code === termCode) throw error;
          // Do not turn an unavailable term into an empty, destructive revision.
          continue;
        }
        const periods = [];
        for (const campusId of new Set(
          lessons.filter((l) => l.day !== null).map((l) => l.campusId),
        )) {
          const response = await session.request(
            new URL("/kbcx/xskbcx_cxRjc.html", base).href,
            {
              method: "POST",
              headers: queryHeaders,
              body: new URLSearchParams({
                xnm: String(term.year),
                xqm: term.semester === 1 ? "3" : "12",
                xqh_id: campusId,
              }),
            },
          );
          periods.push(...parsePeriods(await response.json(), campusId));
        }
        // 校历缺失时保留原有开学日期，已核实的课程仍可更新。
        let calendar;
        try {
          calendar = parseCalendar(calendarHtml, term.code);
        } catch (error) {
          if (!(error instanceof ParserChangedError)) throw error;
        }
        schedules.push({
          term: {
            ...term,
            startDate: calendar?.startDate ?? null,
            maxWeek: Math.max(
              calendar?.maxWeek ?? 1,
              ...lessons.flatMap((l) => l.weeks),
            ),
          },
          lessons,
          periods,
        });
      }
      const currentTerm = schedules[0]?.term.code;
      if (!currentTerm) throw new TimetableNotOpenError("本次未获取到课表，请稍后重试。");
      return { currentTerm, schedules };
    });
  }
}
