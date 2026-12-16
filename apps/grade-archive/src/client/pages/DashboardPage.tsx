import { AlertTriangle, ArrowRight, BookOpen, CalendarRange, ChartSpline, NotebookText, RotateCw } from "lucide-react";
import { lazy, Suspense } from "react";

import { describeSemester } from "../../domain/semester";
import { getDashboard } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";
import "../dashboard.css";

const GradeTrend = lazy(async () => {
  const module = await import("../components/GradeTrend");
  return { default: module.GradeTrend };
});

function score(value: number | null): string { return value === null ? "—" : value.toFixed(2); }
function termLabel(termCode: string, termName: string): string {
  const term = describeSemester(termCode, termName);
  return [term.academicYear, term.season].filter(Boolean).join(" ");
}

export function DashboardPage() {
  const { state, reload } = useApiQuery(getDashboard);
  if (state.status === "loading") return <div className="loading">正在读取本地成绩...</div>;
  if (state.status === "error") return <div className="error-state" role="alert"><AlertTriangle /><div><strong>无法读取成绩</strong><p>{state.error.message}</p><button type="button" onClick={reload}><RotateCw size={15} />重试</button></div></div>;

  const dashboard = state.data;
  const calculationDetail = dashboard.weightedOnly ? "最终加权课程" : "全部已有成绩课程";
  const creditLabel = dashboard.weightedOnly ? "计入学分" : "参与计算学分";
  const courseLabel = dashboard.weightedOnly ? "最终加权课程" : "已有成绩";
  const firstRecentCourse = dashboard.recentCourses[0];
  const sharedRecentTerm = firstRecentCourse && dashboard.recentCourses.every((course) => course.termCode === firstRecentCourse.termCode)
    ? termLabel(firstRecentCourse.termCode, firstRecentCourse.termName) : null;

  if (dashboard.totalCourseCount === 0) return (
    <section className="panel dashboard-empty">
      <BookOpen size={28} aria-hidden="true" />
      <h3>{dashboard.weightedOnly ? "当前计算范围暂无课程" : "从第一份成绩开始"}</h3>
      <p>{dashboard.weightedOnly ? "当前仅统计最终加权课程，可在设置中调整计算范围，或在成绩明细中查看课程。" : "同步教务成绩或导入成绩文件后，在这里查看累计成绩与学期变化。"}</p>
      <a className="primary-button" href="/settings">{dashboard.weightedOnly ? "调整计算范围" : "配置账号或导入成绩"}<ArrowRight size={15} aria-hidden="true" /></a>
    </section>
  );

  return (
    <div className="dashboard">
      {dashboard.weightedOnly && dashboard.pendingCount > 0 ? <div className="notice"><AlertTriangle size={17} /><span>有 {dashboard.pendingCount} 门课程的计入状态待确认，未纳入已确认加权。</span><a href="/courses">查看课程<ArrowRight size={13} aria-hidden="true" /></a></div> : null}
      <section className="dashboard-overview" aria-label="成绩概况">
        <div className="panel dashboard-summary" aria-label="成绩摘要">
          <div className="score-dial">
            <svg viewBox="0 0 160 160" aria-hidden="true">
              <defs>
                <linearGradient id="score-ink" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#8199fb" />
                  <stop offset="1" stopColor="var(--accent)" />
                </linearGradient>
              </defs>
              <circle cx="80" cy="80" r="72" stroke="url(#score-ink)" fill="none" strokeWidth="8"
                strokeLinecap="round" pathLength="100" strokeDasharray={`${Math.max(0, Math.min(dashboard.weightedAverage ?? 0, 100))} 100`}
                transform="rotate(-90 80 80)" visibility={dashboard.weightedAverage ? "visible" : "hidden"} />
            </svg>
            <div className="score-face">
              <span>{dashboard.weightedOnly ? "累计加权" : "全部课程加权"}</span>
              <strong>{score(dashboard.weightedAverage)}</strong>
              <small>{calculationDetail}</small>
            </div>
          </div>
          <dl className="dashboard-stats">
            <div><dt>{creditLabel}</dt><dd>{dashboard.includedCredits.toFixed(1)}</dd></div>
            <div><dt>{courseLabel}</dt><dd>{dashboard.completedCourseCount}<small> / {dashboard.totalCourseCount} 门</small></dd></div>
          </dl>
        </div>
        <div className="panel dashboard-trend">
          <div className="panel-heading"><h3><ChartSpline size={18} aria-hidden="true" />学期成绩趋势</h3><span className="dashboard-legend"><i />加权平均分</span></div>
          <Suspense fallback={<div className="chart-loading">正在绘制趋势...</div>}><GradeTrend semesters={dashboard.semesters} /></Suspense>
        </div>
      </section>
      <div className="dashboard-details">
        <section className="panel dashboard-courses">
          <div className="panel-heading"><div><h3><NotebookText size={18} aria-hidden="true" />最近课程</h3><p>{sharedRecentTerm ?? "按学期排列"} · {dashboard.recentCourses.length} 门课程</p></div><a className="dashboard-link" href="/courses">全部课程<ArrowRight size={14} aria-hidden="true" /></a></div>
          {dashboard.recentCourses.length > 0 ? <div className="table-wrap"><table aria-label="最近课程成绩"><thead><tr><th scope="col">{sharedRecentTerm ? "课程" : "课程 / 学期"}</th><th scope="col">成绩</th><th scope="col">学分</th></tr></thead><tbody>
            {dashboard.recentCourses.map((course) => <tr key={course.id}>
              <td><strong>{course.name}</strong>{!sharedRecentTerm && <small>{termLabel(course.termCode, course.termName)}</small>}</td>
              <td><span className="dashboard-course-score">{course.scoreText ?? "—"}</span></td><td>{course.credits.toFixed(1)}</td>
            </tr>)}
          </tbody></table></div> : <p className="dashboard-no-data">暂无课程记录</p>}
        </section>
        <section className="panel dashboard-semesters">
          <div className="panel-heading"><div><h3><CalendarRange size={18} aria-hidden="true" />学期摘要</h3><p>学分与课程数沿用当前计算口径</p></div><span className="dashboard-count">{dashboard.semesters.length} 学期</span></div>
          {dashboard.semesters.length > 0 ? <div className="dashboard-semester-list">
            {dashboard.semesters.toReversed().map((semester) => <div className="dashboard-semester-row" key={semester.termCode}>
              <div><strong>{termLabel(semester.termCode, semester.termName)}</strong><small>{semester.completedCourseCount} 门课程 · {semester.includedCredits.toFixed(1)} 学分</small></div>
              <b>{score(semester.weightedAverage)}</b>
            </div>)}
          </div> : <p className="dashboard-no-data">暂无学期记录</p>}
        </section>
      </div>
    </div>
  );
}
