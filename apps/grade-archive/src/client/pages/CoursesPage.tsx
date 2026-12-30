import { Button, ControlLabel, DataTable, ErrorState, Input, Panel, Select, TableFrame, useToast } from "../components/ui";
import { StudyPlan } from "../components/StudyPlan";
import { AlertTriangle, GraduationCap, Calculator, RefreshCw, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { isInclusionEditable } from "../../domain/course-inclusion.js";
import { sortTermCodesNewestFirst } from "../../domain/semester.js";
import { snapshots, ApiError, getCourses, setCourseInclusion, startSync, type InclusionStatus } from "../api";
import { PageTransition } from "../components/PageTransition";
import { GradeTrial } from "../components/GradeTrial";
import { SemesterTimeline, type SemesterTimelineItem } from "../components/SemesterTimeline";
import "../course-status.css";
import { useApiQuery } from "../hooks/useApiQuery";

const statusLabel: Readonly<Record<InclusionStatus, string>> = { included: "计入", excluded: "不计入", pending: "待确认" };

const statusOptions = Object.entries(statusLabel).map(([value, label]) => ({ value, label }));

export function CoursesPage() {
  const { state, reload } = useApiQuery(getCourses, snapshots.courses, "成绩明细");
  const { begin } = useToast();
  const [testing, setTesting] = useState(() => new URLSearchParams(location.search).has("trial"));
  function changeMode(active: boolean) {
    setTesting(active);
    const url = new URL(location.href);
    if (active) url.searchParams.set("trial", "1");
    else url.searchParams.delete("trial");
    history.replaceState(history.state, "", url);
  }
  const params=new URLSearchParams(location.search);
  const [plan,setPlan]=useState(false);
  const [query, setQuery] = useState(() => params.get("course")??"");
  const [selectedTerm, setSelectedTerm] = useState<string | null>(()=>params.get("term"));
  const [savingId, setSavingId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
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
    if (!params.get("term") && terms.length && selectedTerm !== null && activeTerm !== selectedTerm) setSelectedTerm(activeTerm);
  }, [activeTerm, selectedTerm,terms.length]);
  const filtered = useMemo(() => courses.filter((course) => {
    const haystack = `${course.name} ${course.courseCode ?? ""}`.toLocaleLowerCase("zh-CN");
    return course.termCode === activeTerm && haystack.includes(deferredQuery);
  }), [activeTerm, courses, deferredQuery]);

  function notifyError(error: unknown, notify: ReturnType<typeof begin>) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ApiError && error.code === "MISSING_CREDENTIALS") {
      notify({ kind: "error", message, action: { label: "去设置", href: "/settings" } });
      return;
    }
    notify({
      kind: "error",
      message,
    });
  }

  async function update(id: string, inclusionStatus: InclusionStatus) {
    setSavingId(id);
    const finish = begin("inclusion:" + id, "正在保存计入状态");
    try {
      await setCourseInclusion(id, inclusionStatus);
      finish({ kind: "success", message: "计入状态已更新" });
      reload();
    }
    catch (error) { notifyError(error, finish); }
    finally { setSavingId(null); }
  }

  async function synchronize() {
    setSyncing(true);
    const finish = begin("grades", "正在同步成绩");
    try {
      const result = await startSync();
      finish({ kind: "success", message: `已同步 ${result.fetchedCount} 门课程` });
      reload();
    } catch (error) {
      notifyError(error, finish);
    } finally {
      setSyncing(false);
    }
  }

  const details = state.status === "error" ? <ErrorState><AlertTriangle /><div><strong>无法读取课程</strong><p>{state.error.message}</p></div></ErrorState>
    : <Panel className="courses-panel"><div className="courses-layout">
    {!terms.length && <div className="semester-placeholder">{state.status === "loading" ? "读取中…" : "暂无学期"}</div>}
    <SemesterTimeline items={terms} selectedTermCode={activeTerm} disabled={syncing} onSelect={setSelectedTerm} />
    <div className="courses-main">
      <div className="toolbar"><ControlLabel className="search-field"><Search size={16} /><Input aria-label="搜索课程" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索课程名称或代码" /></ControlLabel>
        <span className="result-count">{state.status === "loading" ? "读取中…" : `${filtered.length} 门课程`}</span>
        <Button onClick={()=>setPlan(true)}><GraduationCap size={16}/>培养方案</Button>
        {plan&&<StudyPlan close={()=>setPlan(false)}/>}
        <Button onClick={() => changeMode(true)}><Calculator size={16} />测试成绩</Button>
        <Button variant="primary" onClick={() => void synchronize()} disabled={syncing || savingId !== null}><RefreshCw size={16} className={syncing ? "spin" : ""} />{syncing ? "正在同步" : "立即同步"}</Button></div>
      <TableFrame className="course-table"><DataTable><thead><tr><th>课程</th><th>学期</th><th>成绩</th><th>学分</th><th>类别</th><th>计入状态</th></tr></thead><tbody>{filtered.map((course) => <tr key={course.id}><td><strong>{course.name}</strong>{course.courseCode ? <small>{course.courseCode}</small> : null}</td><td>{course.termName}</td><td>{course.scoreText ?? "--"}</td><td>{course.credits.toFixed(1)}</td><td>{course.category ?? "--"}</td><td>{isInclusionEditable(course.category)
        ? <Select
            className={`status-select ${course.inclusionStatus}`}
            aria-label={`${course.name}计入状态`}
            value={course.inclusionStatus}
            disabled={syncing || savingId === course.id}
            onChange={value => void update(course.id, value as InclusionStatus)}
            options={statusOptions}
          />
        : <span className={`status-text ${course.inclusionStatus}`}>{statusLabel[course.inclusionStatus]}</span>}</td></tr>)}</tbody></DataTable>
        {!filtered.length && <p className="courses-empty">{state.status === "loading" ? "正在读取课程…" : query ? "没有匹配的课程" : "暂无课程"}</p>}
      </TableFrame>
    </div>
  </div></Panel>;

  return <PageTransition name={testing ? "trial" : "list"}>
    {testing ? <GradeTrial onClose={() => changeMode(false)} /> : details}
  </PageTransition>;
}
