import { AlertTriangle, RefreshCw, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { isInclusionEditable } from "../../domain/course-inclusion.js";
import { sortTermCodesNewestFirst } from "../../domain/semester.js";
import { ApiError, getCourses, setCourseInclusion, startSync, type InclusionStatus } from "../api";
import { SemesterTimeline, type SemesterTimelineItem } from "../components/SemesterTimeline";
import "../course-status.css";
import { useApiQuery } from "../hooks/useApiQuery";

const statusLabel: Readonly<Record<InclusionStatus, string>> = { included: "计入", excluded: "不计入", pending: "待确认" };

export function CoursesPage() {
  const { state, reload } = useApiQuery(getCourses);
  const [query, setQuery] = useState("");
  const [weightedOnly, setWeightedOnly] = useState(false);
  const [selectedTerm, setSelectedTerm] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [mutationErrorCode, setMutationErrorCode] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [autoSyncAttempted, setAutoSyncAttempted] = useState(false);
  const deferredQuery = useDeferredValue(query.trim().toLocaleLowerCase("zh-CN"));

  const courses = state.status === "success" ? state.data : [];
  const terms = useMemo<SemesterTimelineItem[]>(() => {
    const grouped = new Map<string, { termName: string; courseCount: number }>();
    for (const course of courses) {
      const current = grouped.get(course.termCode);
      grouped.set(course.termCode, {
        termName: course.termName,
        courseCount: (current?.courseCount ?? 0) + 1,
      });
    }
    return sortTermCodesNewestFirst([...grouped.keys()]).map((termCode) => {
      const term = grouped.get(termCode);
      if (term === undefined) throw new Error(`学期 ${termCode} 分组结果缺失`);
      return { termCode, termName: term.termName, courseCount: term.courseCount };
    });
  }, [courses]);
  const activeTerm = terms.some((term) => term.termCode === selectedTerm)
    ? selectedTerm
    : terms[0]?.termCode ?? null;
  useEffect(() => {
    if (selectedTerm !== null && activeTerm !== selectedTerm) setSelectedTerm(activeTerm);
  }, [activeTerm, selectedTerm]);
  const filtered = useMemo(() => courses.filter((course) => {
    const haystack = `${course.name} ${course.courseCode ?? ""}`.toLocaleLowerCase("zh-CN");
    const countsTowardWeighted = course.inclusionStatus === "included" && course.scoreNumeric !== null;
    return course.termCode === activeTerm && haystack.includes(deferredQuery) && (!weightedOnly || countsTowardWeighted);
  }), [activeTerm, courses, deferredQuery, weightedOnly]);

  async function update(id: string, inclusionStatus: InclusionStatus) {
    setSavingId(id); setMutationError(null); setMutationErrorCode(null); setSyncMessage(null);
    try { await setCourseInclusion(id, inclusionStatus); reload(); }
    catch (error) {
      setMutationError(error instanceof Error ? error.message : String(error));
      setMutationErrorCode(error instanceof ApiError ? error.code : null);
    }
    finally { setSavingId(null); }
  }

  async function synchronize() {
    setSyncing(true); setMutationError(null); setMutationErrorCode(null); setSyncMessage(null);
    try {
      const result = await startSync();
      setSyncMessage(`已同步 ${result.fetchedCount} 门课程`);
      reload();
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : String(error));
      setMutationErrorCode(error instanceof ApiError ? error.code : null);
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (state.status !== "success" || state.data.length !== 0 || autoSyncAttempted) return;
    setAutoSyncAttempted(true);
    void synchronize();
  }, [autoSyncAttempted, state]);

  if (state.status === "loading") return <div className="loading">正在读取课程...</div>;
  if (state.status === "error") return <div className="error-state" role="alert"><AlertTriangle /><div><strong>无法读取课程</strong><p>{state.error.message}</p></div></div>;

  return <section className="panel courses-panel"><div className="courses-layout">
    <SemesterTimeline items={terms} selectedTermCode={activeTerm} disabled={syncing} onSelect={setSelectedTerm} />
    <div className="courses-main">
      <div className="toolbar"><label className="search-field"><Search size={16} /><input aria-label="搜索课程" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索课程名称或代码" /></label>
        <label className="weighted-toggle"><input type="checkbox" checked={weightedOnly} onChange={(event) => setWeightedOnly(event.target.checked)} />只看计入最终加权</label>
        <span className="result-count">{filtered.length} 门课程</span>
        <button className="primary-button" type="button" onClick={() => void synchronize()} disabled={syncing || savingId !== null}><RefreshCw size={16} className={syncing ? "spin" : ""} />{syncing ? "正在同步" : "立即同步"}</button></div>
      {mutationError ? <div className="error-banner course-feedback" role="alert">{mutationError}{mutationErrorCode === "MISSING_CREDENTIALS" ? <a className="inline-action" href="/settings">去设置</a> : null}</div> : null}
      {syncMessage ? <div className="success-banner course-feedback">{syncMessage}</div> : null}
      <div className="table-wrap course-table"><table><thead><tr><th>课程</th><th>学期</th><th>成绩</th><th>学分</th><th>类别</th><th>计入状态</th></tr></thead><tbody>{filtered.map((course) => <tr key={course.id}><td><strong>{course.name}</strong>{course.courseCode ? <small>{course.courseCode}</small> : null}</td><td>{course.termName}</td><td>{course.scoreText ?? "--"}</td><td>{course.credits.toFixed(1)}</td><td>{course.category ?? "--"}</td><td>{isInclusionEditable(course.category)
        ? <select className={`status-select ${course.inclusionStatus}`} aria-label={`${course.name}计入状态`} value={course.inclusionStatus} disabled={syncing || savingId === course.id} onChange={(event) => void update(course.id, event.target.value as InclusionStatus)}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        : <span className={`status-text ${course.inclusionStatus}`}>{statusLabel[course.inclusionStatus]}</span>}</td></tr>)}</tbody></table></div>
    </div>
  </div></section>;
}
