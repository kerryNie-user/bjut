import { usePageLoading } from "../hooks/usePageLoading";
import type { ExamView } from "../../domain/exams.js";
import { CalendarDays, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { useTermData } from "../hooks/useTermData";
import { useToast } from "../components/ToastProvider";
import { describeSemester } from "../../domain/semester.js";
import { snapshots, ApiError, getExams, syncExams } from "../api";
import { Button } from "../components/ui/Button";
import { Select } from "../components/ui/Select";
import { startupReady } from "../startup";
import "../exams.css";

function termLabel(code: string) {
  const { academicYear, season } = describeSemester(code, code);
  return season ? `${academicYear} · ${season}` : academicYear;
}

function checkedTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ExamTime({ value }: { value: string }) {
  const match = /^(\d{4}-\d{2}-\d{2})\((\d{1,2}:\d{2}-\d{1,2}:\d{2})\)$/.exec(value);
  if (!match) return value || "时间待定";
  const date = new Date(`${match[1]}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return value;
  const weekday = date.toLocaleDateString("zh-CN", { timeZone: "UTC", weekday: "short" });
  return (
    <>
      <time dateTime={match[1]}>{match[1]} {weekday}</time>{" "}
      <strong>{match[2]}</strong>
    </>
  );
}

function ExamTable({ exams }: Pick<ExamView, "exams">) {
  const showSeat = exams.some((exam) => exam.seat);
  return (
    <table className="exam-table" aria-label="考试安排">
      <thead>
        <tr>
          <th scope="col">考试时间</th>
          <th scope="col">课程</th>
          <th scope="col">考试地点</th>
          {showSeat && <th scope="col">座位号</th>}
        </tr>
      </thead>
      <tbody>
        {exams.map((exam, index) => (
          <tr key={index}>
            <td className="exam-time"><ExamTime value={exam.time} /></td>
            <td className="exam-course">
              <strong>{exam.name}</strong>
              {exam.courseCode && <small>{exam.courseCode}</small>}
            </td>
            <td className="exam-location">
              {exam.location || "地点待定"}
              {exam.campus && !exam.location.includes(exam.campus) && <small>{exam.campus}</small>}
            </td>
            {showSeat && <td className="exam-seat"><span>座位号 </span>{exam.seat || "—"}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ExamsPage() {
  const [request, setRequest] = useState<{ term?: string; automatic: boolean }>({ automatic: true });
  const { data, accept, select } = useTermData(snapshots.exams);
  const { notify } = useToast();
  const [busy, setBusy] = useState(true);
  usePageLoading(busy && !data);
  const [failed, setFailed] = useState(false);
  const { term, automatic } = request;
  const view = term && term !== data?.termCode ? null : data;

  useEffect(() => {
    let active = true;
    setBusy(true);
    setFailed(false);
    const resume = () => setRequest({ ...request });
    async function refresh() {
      try {
        if (automatic) {
          const cached = await getExams(term);
          if (!active) return;
          accept(cached, term);
          await startupReady;
          if (!active) return;
          if (document.visibilityState === "hidden") {
            document.addEventListener("visibilitychange", resume, { once: true });
            return;
          }
        }
        await syncExams(term, { automatic });
        if (!active) return;
        const latest = await getExams(term);
        if (active) {
          accept(latest, term);
          if (!automatic) notify({ kind: "success", message: "考试安排已更新" });
        }
      } catch (cause) {
        if (!active) return;
        const detail = cause instanceof ApiError && cause.code !== "INVALID_RESPONSE"
          ? cause.message
          : "请稍后重试。";
        setFailed(true);
        notify({ kind: "error", message: `考试安排更新失败，${detail}` });
      } finally {
        if (active) setBusy(false);
      }
    }
    void refresh();
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", resume);
    };
  }, [request, notify, accept]);

  return (
    <section className="exams-page" aria-label="考试安排">
      <div className="exam-toolbar">
        <div className="term-filter">
          <CalendarDays size={17} aria-hidden="true" />
          <Select
            aria-label="学期"
            value={term ?? data?.termCode ?? ""}
            onChange={value => {
              const current = value === data?.currentTerm;
              select(current ? undefined : value);
              setRequest(current ? { automatic: true } : { term: value, automatic: true });
            }}
            options={data?.terms.length
              ? data.terms.map(code => ({ value: code, label: termLabel(code) }))
              : [{ value: "", label: "当前学期" }]}
          />
        </div>
        <Button
          disabled={busy}
          aria-label="同步考试安排"
          onClick={() => setRequest({ ...request, automatic: false })}
        >
          <RefreshCw size={15} className={busy ? "spin" : ""} aria-hidden="true" />
          {busy ? "同步中" : "立即同步"}
        </Button>
      </div>
      <div className="exam-meta">{view?.checkedAt ? <>
          <span>共 {view.exams.length} 场考试</span>
          <span>上次同步 {checkedTime(view.checkedAt)}</span>
      </> : <span>{!busy && "尚未同步"}</span>}</div>
      {view?.exams.length ? (
        <div className="panel exam-list"><ExamTable exams={view.exams} /></div>
      ) : (
        <div className="panel loading" role="status">
          {failed && !view ? "无法读取考试安排" : busy && !view ? "正在读取考试安排…" : view?.checkedAt ? "该学期暂无考试安排" : "尚未同步该学期的考试安排"}
        </div>
      )}
    </section>
  );
}
