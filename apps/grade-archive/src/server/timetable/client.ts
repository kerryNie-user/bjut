import { z } from "zod";
import {
  ParserChangedError,
  RequestRejectedError,
  TimetableNotOpenError,
} from "../../domain/errors.js";
import type { TimetableData } from "../../domain/timetable.js";
import { ZhengfangClient } from "../jwgl/client.js";
import type { SyncCredentials } from "../sync/sync-service.js";
import {
  parseCalendar,
  parseLessons,
  parsePeriods,
  parseTimetablePage,
} from "./parser.js";

export interface TimetableAdapter {
  fetch(
    credentials: SyncCredentials,
    termCode?: string,
  ): Promise<{ currentTerm: string; schedules: TimetableData[] }>;
}
export class ZhengfangTimetableClient implements TimetableAdapter {
  constructor(
    private readonly client: Pick<
      ZhengfangClient,
      "withSession"
    > = new ZhengfangClient(),
  ) {}
  fetch(credentials: SyncCredentials, termCode?: string) {
    return this.client.withSession(credentials, async (session, base) => {
      const page = await session.request(
        new URL("/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151", base).href,
      );
      const current = parseTimetablePage(await page.text());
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
            headers: { "content-type": "application/x-www-form-urlencoded" },
          },
        );
        const payload: unknown = await response.json();
        const identity = z
          .object({
            xsxx: z.object({
              XNM: z.coerce.number(),
              XQM: z.string(),
              NJDM_ID: z.coerce.number().int().min(2000).max(current.year),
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
      const initial = await query(current.year, current.semester);
      const available = [];
      for (let year = current.year; year >= initial.admissionYear; year--)
        for (const semester of [2, 1]) {
          if (year === current.year && semester > current.semester) continue;
          available.push({
            year,
            semester,
            code: `${year}-${year + 1}-${semester}`,
          });
        }
      if (termCode && !available.some((t) => t.code === termCode))
        throw new RequestRejectedError(
          "INVALID_REQUEST",
          "该学期不在入学至当前学期范围内",
        );
      const calendarResponse = await session.request(
        new URL("/xtgl/index_cxAreaFive.html", base).href,
      );
      const calendarHtml = await calendarResponse.text();
      const schedules: TimetableData[] = [];
      let currentTerm: string | undefined;
      for (const term of available) {
        // A historical refresh must still preserve the newest available default.
        if (termCode && currentTerm && term.code !== termCode) continue;
        const raw =
          term.code === current.code
            ? initial
            : await query(term.year, term.semester);
        let lessons;
        try {
          lessons = parseLessons(raw.payload);
        } catch (error) {
          if (!(error instanceof TimetableNotOpenError) || term.code === termCode) throw error;
          // Do not turn an unavailable term into an empty, destructive revision.
          continue;
        }
        currentTerm ??= term.code;
        if (termCode && term.code !== termCode) continue;
        const periods = [];
        for (const campusId of new Set(
          lessons.filter((l) => l.day !== null).map((l) => l.campusId),
        )) {
          const response = await session.request(
            new URL("/kbcx/xskbcx_cxRjc.html", base).href,
            {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({
                xnm: String(term.year),
                xqm: term.semester === 1 ? "3" : "12",
                xqh_id: campusId,
              }),
            },
          );
          periods.push(...parsePeriods(await response.json(), campusId));
        }
        const calendar = parseCalendar(calendarHtml, term.code);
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
      if (!currentTerm || schedules.length === 0) throw new TimetableNotOpenError("暂无已开放的课表学期，请稍后再试。");
      return { currentTerm, schedules };
    });
  }
}
