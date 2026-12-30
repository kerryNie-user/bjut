import { Button, Panel, Select, useToast } from "../components/ui";
import { usePageLoading } from "../hooks/usePageLoading";
import { useClock } from "../hooks/useCachedResource";
import { activeExams, examTimeline } from "../../domain/agenda";
import { termCodeSchema } from "../../domain/timetable";
import { ExamTimeline } from "../components/ExamTimeline";
import { useLearningTasks } from "../hooks/useAgenda";
import { useOptionalLearningStatus } from "../hooks/useLearningStatus";
import { useStoredValue } from "../hooks/useStoredValue";
import { z } from "zod";
import { CalendarDays, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { useTermData } from "../hooks/useTermData";
import { describeSemester } from "../../domain/semester.js";
import { snapshots, ApiError, getExams, syncExams } from "../api";
import { onRefresh } from "../startup";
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

export function ExamsPage() {
  const params = new URLSearchParams(location.search);
  const target = params.get("course");
  const initialTerm = termCodeSchema.safeParse(params.get("term")).data;
  const tasks = useLearningTasks("exam");
  const libraryId = useOptionalLearningStatus()?.status?.libraryId;
  const [source, setSource] = useStoredValue(
    "bjut:exam-source",
    z.enum(["all", "school", "learning"]),
    "all",
  );
  const [request, setRequest] = useState<{ term?: string; automatic: boolean }>(
    initialTerm ? { term: initialTerm, automatic: true } : { automatic: true },
  );
  const { data, accept, select } = useTermData(snapshots.exams, initialTerm);
  const { begin } = useToast();
  const [busy, setBusy] = useState(true);
  usePageLoading(busy && !data);
  const [failed, setFailed] = useState(false);
  const { term, automatic } = request;
  const view = term && term !== data?.termCode ? null : data;
  const activeSource = target || !tasks.allowed ? "all" : source;
  const now = useClock();
  const showTasks = tasks.allowed && activeSource !== "school";
  const showSchool = activeSource !== "learning";
  const active = activeExams(
    examTimeline(view?.exams ?? [], showTasks ? (tasks.data?.items ?? []) : [], view?.termCode),
    now,
  );
  const exams = active.flatMap((e) => (e.source === "教务" ? [e.exam] : []));
  const timeline = showSchool ? active : active.filter((item) => item.source === "学习通");
  const refreshing = (showSchool && busy) || (showTasks && tasks.loading);
  const lastChecked =
    showSchool && view?.checkedAt ? view.checkedAt : showTasks ? tasks.data?.checkedAt : null;
  const stale = [
    showSchool && failed && (view?.checkedAt ? "保留上次教务安排" : "教务读取失败"),
    showTasks && tasks.error && (tasks.data ? "保留上次学习通清单" : "学习通读取失败"),
  ]
    .filter(Boolean)
    .join(" · ");
  useEffect(() => {
    if (target && view?.checkedAt)
      document.querySelector(".exam-focus")?.scrollIntoView?.({ block: "nearest" });
  }, [target, view]);

  useEffect(() => {
    let active = true;
    setBusy(true);
    setFailed(false);
    const resume = () => setRequest({ ...request, automatic: true });
    const unsubscribe = onRefresh("Exams", resume);
    const finish = begin("exam-sync", "正在查询考试安排", !automatic);
    async function refresh() {
      try {
        if (automatic) {
          const cached = await getExams(term);
          if (!active) return;
          accept(cached, term);
          if (document.visibilityState === "hidden") {
            finish();
            document.addEventListener("visibilitychange", resume, { once: true });
            return;
          }
        }
        await syncExams(term, { automatic });
        if (!active) return;
        const latest = await getExams(term);
        if (active) {
          accept(latest, term);
          finish(automatic ? undefined : "考试安排已更新");
        }
      } catch (cause) {
        if (!active) return;
        const detail =
          cause instanceof ApiError && cause.code !== "INVALID_RESPONSE" ? cause.message : "请稍后重试。";
        setFailed(true);
        finish({ kind: "error", message: `考试安排更新失败，${detail}` });
      } finally {
        if (active) setBusy(false);
      }
    }
    void refresh();
    return () => {
      active = false;
      finish();
      unsubscribe();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [request, begin, accept]);

  return (
    <section className="exams-page" aria-label="考试安排">
      <div className="exam-toolbar">
        <div className="term-filter">
          <CalendarDays size={17} aria-hidden="true" />
          <Select
            disabled={activeSource === "learning"}
            aria-label="学期"
            value={term ?? data?.termCode ?? ""}
            onChange={(value) => {
              const url = new URL(location.href);
              url.searchParams.delete("course");
              url.searchParams.set("term", value);
              history.replaceState(history.state, "", url);
              const current = value === data?.currentTerm;
              select(current ? undefined : value);
              setRequest(current ? { automatic: true } : { term: value, automatic: true });
            }}
            options={
              data?.terms.length
                ? data.terms.map((code) => ({ value: code, label: termLabel(code) }))
                : [{ value: "", label: "当前学期" }]
            }
          />
        </div>
        {tasks.allowed && (
          <Select
            className="exam-filter"
            aria-label="考试来源"
            value={activeSource}
            options={[
              { value: "all", label: "全部来源" },
              { value: "school", label: "教务" },
              { value: "learning", label: "学习通" },
            ]}
            onChange={(v) => {
              if (target) {
                const url = new URL(location.href);
                url.searchParams.delete("course");
                history.replaceState(history.state, "", url);
              }
              setSource(v as typeof source);
            }}
          />
        )}
        <div className="exam-sync">
          <span className="exam-meta">
            {stale || (lastChecked ? "上次同步 " + checkedTime(lastChecked) : "")}
          </span>
          <Button
            disabled={refreshing}
            aria-label="同步考试安排"
            onClick={() => {
              if (activeSource !== "school") tasks.reload();
              if (activeSource !== "learning") setRequest({ ...request, automatic: false });
            }}
          >
            <RefreshCw size={15} className={refreshing ? "spin" : ""} aria-hidden="true" />
            {refreshing ? "同步中" : "立即同步"}
          </Button>
        </div>
      </div>
      {timeline.length ? (
        <ExamTimeline
          key={(libraryId ?? "") + view?.termCode}
          events={timeline}
          official={exams}
          scope={(libraryId ?? "") + ":" + view?.termCode}
          focus={target}
        />
      ) : (
        <Panel as="div" className="loading" role="status">
          {activeSource === "learning"
            ? tasks.loading && !tasks.data
              ? "正在读取学习通测验…"
              : tasks.error || "暂无学习通测验"
            : failed && !view
              ? "无法读取考试安排"
              : busy && !view
                ? "正在读取考试安排…"
                : view?.checkedAt
                  ? view.exams.length
                    ? "暂无待参加的考试"
                    : "该学期暂无考试安排"
                  : "尚未同步该学期的考试安排"}
        </Panel>
      )}
    </section>
  );
}
