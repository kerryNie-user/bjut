import { ParserChangedError, RequestRejectedError } from "../../domain/errors.js";
import type { Exam, ExamResult } from "../../domain/exams.js";
import { ZhengfangClient } from "../jwgl/client.js";
import type { SyncCredentials } from "../sync/sync-service.js";
import { parseExamPage, parseExamResults } from "./parser.js";

export interface ExamAdapter {
  fetch(credentials: SyncCredentials, termCode?: string): Promise<ExamResult>;
}

const examPath = "/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105";

export class ZhengfangExamClient implements ExamAdapter {
  constructor(private readonly client: Pick<ZhengfangClient, "withSession"> = new ZhengfangClient()) {}

  fetch(credentials: SyncCredentials, term?: string): Promise<ExamResult> {
    return this.client.withSession(credentials, async (session, base) => {
      const url = new URL(examPath, base);
      const page = await session.request(url.href);
      const { currentTerm, terms } = parseExamPage(await page.text());
      const termCode = term ?? currentTerm;
      if (!terms.includes(termCode)) throw new RequestRejectedError("INVALID_REQUEST", "该学期不在考试查询范围内");

      url.searchParams.set("doType", "query");
      const query = async (pageNumber: number) => {
        const response = await session.request(url.href, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-requested-with": "XMLHttpRequest" },
          body: new URLSearchParams({
            xnm: termCode.slice(0, 4), xqm: termCode.endsWith("-1") ? "3" : "12",
            ksmcdmb_id: "", kch: "", kc: "", ksrq: "", kkbm_id: "",
            _search: "false", nd: String(Date.now()), time: "0",
            "queryModel.showCount": "100", "queryModel.currentPage": String(pageNumber),
            "queryModel.sortName": "", "queryModel.sortOrder": "asc",
          }),
        });
        return parseExamResults(await response.text(), credentials.username, termCode, pageNumber);
      };
      const { exams, totalPage, totalCount, admissionYear } = await query(1);
      for (let i = 2; i <= totalPage; i++) {
        const next = await query(i);
        if (next.totalCount !== totalCount || next.totalPage !== totalPage)
          throw new ParserChangedError("查询过程中考试安排发生了变化");
        exams.push(...next.exams);
      }
      if (exams.length !== totalCount) throw new ParserChangedError("考试安排不完整");
      // 教务时间形如 2027-01-04(13:30-15:05)，待定场次排在最后。
      const sortKey = (exam: Exam) => /^\d{4}-\d{2}-\d{2}/.test(exam.time) ? exam.time : "\uffff";
      exams.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
      const available = admissionYear && /^20\d{2}$/.test(admissionYear) && admissionYear <= termCode.slice(0, 4)
        ? terms.filter(code => code >= admissionYear) : terms;
      return { currentTerm, termCode, terms: available, exams };
    });
  }
}
