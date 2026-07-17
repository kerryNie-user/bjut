import { AlertTriangle, RotateCw } from "lucide-react";
import { lazy, Suspense } from "react";

import { getDashboard } from "../api";
import { Metric } from "../components/Metric";
import { useApiQuery } from "../hooks/useApiQuery";

const GradeTrend = lazy(async () => {
  const module = await import("../components/GradeTrend");
  return { default: module.GradeTrend };
});

function score(value: number | null): string { return value === null ? "--" : value.toFixed(2); }

export function DashboardPage() {
  const { state, reload } = useApiQuery(getDashboard);
  if (state.status === "loading") return <div className="loading">正在读取本地成绩...</div>;
  if (state.status === "error") return <div className="error-state" role="alert"><AlertTriangle /><div><strong>无法读取成绩</strong><p>{state.error.message}</p><button type="button" onClick={reload}><RotateCw size={15} />重试</button></div></div>;

  const dashboard = state.data;
  const calculationDetail = dashboard.weightedOnly ? "最终加权课程" : "全部已有成绩课程";
  const creditLabel = dashboard.weightedOnly ? "计入学分" : "参与计算学分";
  const courseLabel = dashboard.weightedOnly ? "最终加权课程" : "已有成绩";
  return (
    <>
      {dashboard.weightedOnly && dashboard.pendingCount > 0 ? <div className="notice"><AlertTriangle size={17} /><span>有 {dashboard.pendingCount} 门课程的计入状态待确认，未纳入已确认加权。</span></div> : null}
      <section className="metrics" aria-label="成绩摘要">
        <Metric label={dashboard.weightedOnly ? "累计加权" : "全部课程加权"} value={score(dashboard.weightedAverage)} detail={calculationDetail} />
        <Metric label={creditLabel} value={dashboard.includedCredits.toFixed(1)} detail={calculationDetail} />
        <Metric label={courseLabel} value={String(dashboard.completedCourseCount)} detail={`共 ${dashboard.totalCourseCount} 门课程`} />
      </section>
      <div className="dashboard-grid">
        <section className="panel trend-panel"><div className="panel-heading"><h3>历学期成绩</h3><span>{dashboard.weightedOnly ? "最终加权平均" : "全部课程加权平均"}</span></div><Suspense fallback={<div className="chart-loading">正在绘制趋势...</div>}><GradeTrend semesters={dashboard.semesters} /></Suspense></section>
        <section className="panel semester-panel"><div className="panel-heading"><h3>学期摘要</h3><span>{dashboard.semesters.length} 个学期</span></div>
          <div className="semester-list">{dashboard.semesters.toReversed().map((semester) => <div className="semester-row" key={semester.termCode}><div><strong>{semester.termName}</strong><small>{semester.completedCourseCount} 门{courseLabel} · {semester.includedCredits.toFixed(1)} {creditLabel}</small></div><b>{score(semester.weightedAverage)}</b></div>)}</div>
        </section>
      </div>
      <section className="panel recent-panel"><div className="panel-heading"><h3>最近课程</h3><a href="/courses">查看全部课程</a></div>
        <div className="table-wrap"><table><thead><tr><th>课程</th><th>学期</th><th>成绩</th><th>学分</th></tr></thead><tbody>{dashboard.recentCourses.map((course) => <tr key={course.id}><td>{course.name}</td><td>{course.termName}</td><td>{course.scoreText ?? "--"}</td><td>{course.credits.toFixed(1)}</td></tr>)}</tbody></table></div>
      </section>
    </>
  );
}
