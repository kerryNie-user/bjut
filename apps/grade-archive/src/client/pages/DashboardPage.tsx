import { Action, DataTable, ErrorState, PageLink, Panel, PanelHeading, TableFrame } from "../components/ui";
import { TodaySchedule, UpcomingTests } from "../components/HomeAgenda";
import { useHomeLayout } from "../hooks/useHomeLayout";
import { GradeRankings } from "../components/GradeRankings";
import { AlertTriangle, ArrowRight, CalendarRange, ChartSpline, NotebookText, RotateCw } from "lucide-react";
import { lazy, Suspense } from "react";

import { describeSemester } from "../../domain/semester";
import { gradeTrend } from "../../domain/grade-trend";
import { snapshots, getDashboard } from "../api";
import { usePageLoading } from "../hooks/usePageLoading";
import { useApiQuery } from "../hooks/useApiQuery";
import "../dashboard.css";

const GradeTrend = lazy(async () => {
  const module = await import("../components/GradeTrend");
  return { default: module.GradeTrend };
});

function ChartLoading() {
  usePageLoading(true);
  return <div className="chart-loading" />;
}

function score(value: number | null): string { return value === null ? "—" : value.toFixed(2); }
function termLabel(termCode: string, termName: string): string {
  const term = describeSemester(termCode, termName);
  return [term.academicYear, term.season].filter(Boolean).join(" ");
}

export function DashboardPage() {
  const layout=useHomeLayout().filter(r=>r.visible);
  if(!layout.length)return <Panel className="home-empty">首页模块已隐藏
    <PageLink className="dashboard-link" href="/settings#home-layout">设置首页显示<ArrowRight size={14}/></PageLink>
  </Panel>;
  return <div className="home-layout">
    {layout.map(({id},i)=>{
      if(id==="grades")return <GradeOverview key={id}/>;
      const paired=[layout[i-1],layout[i+1]].some(r=>r&&r.id!=="grades");
      return <div key={id} className={paired?"home-half":"home-wide"}>
        {id==="today"?<TodaySchedule/>:<UpcomingTests/>}
      </div>
    })}
  </div>;
}

const gradeSources = ["Grades", "Rankings"] as const;

function GradeOverview() {
  const { state, reload } = useApiQuery(getDashboard, snapshots.dashboard, "成绩总览", gradeSources);
  const loading = state.status === "loading";
  if (state.status === "error") return <ErrorState><AlertTriangle /><div><strong>无法读取成绩</strong><p>{state.error.message}</p><Action onClick={reload}><RotateCw size={15} />重试</Action></div></ErrorState>;

  const dashboard = state.status === "success" ? state.data : {
    weightedOnly: true, weightedAverage: null, completedCourseCount: 0, totalCourseCount: 0, pendingCount: 0,
    includedCredits: 0, recentCourses: [], semesters: [], rankings: null,
  };
  const creditLabel = dashboard.weightedOnly ? "计入学分" : "参与计算学分";
  const trend = gradeTrend(dashboard.semesters, dashboard.rankings);
  const progress = Math.min(dashboard.weightedAverage ?? 0, 100);
  const courseLabel = dashboard.weightedOnly ? "计入课程" : "已出分课程";
  const firstRecentCourse = dashboard.recentCourses[0];
  const sharedRecentTerm = firstRecentCourse && dashboard.recentCourses.every((course) => course.termCode === firstRecentCourse.termCode)
    ? termLabel(firstRecentCourse.termCode, firstRecentCourse.termName) : null;

  return (
    <div className="dashboard" aria-busy={loading}>
      {dashboard.weightedOnly && dashboard.pendingCount > 0 ? <div className="notice"><AlertTriangle size={17} /><span>{dashboard.pendingCount} 门课程待确认</span><PageLink href="/courses">查看课程<ArrowRight size={13} aria-hidden="true" /></PageLink></div> : null}
      <section className="dashboard-overview" aria-label="成绩概况">
        <Panel as="div" className="dashboard-summary" aria-label="成绩摘要">
          <div className="score-dial">
            <svg viewBox="0 0 160 160" aria-hidden="true">
              <defs>
                <linearGradient id="score-ink" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#8199fb" />
                  <stop offset="1" stopColor="var(--accent)" />
                </linearGradient>
              </defs>
              {progress > 0 && <circle cx="80" cy="80" r="72" stroke="url(#score-ink)" fill="none" strokeWidth="8"
                strokeLinecap="round" pathLength="100" strokeDasharray={`${progress} 100`}
                transform="rotate(-90 80 80)" />}
            </svg>
            <div className="score-face">
              <span>{dashboard.weightedOnly ? "累计加权" : "全部课程加权"}</span>
              <strong>{score(dashboard.weightedAverage)}</strong>
            </div>
          </div>
          <dl className="dashboard-stats">
            <div><dt>{creditLabel}</dt><dd>{dashboard.includedCredits ? Number(dashboard.includedCredits.toFixed(4)) : "—"}</dd></div>
            <div><dt>{courseLabel}</dt><dd>{dashboard.completedCourseCount}<small> 门</small></dd></div>
          </dl>
        </Panel>
        <Panel as="div" className="dashboard-trend">
          <PanelHeading as="div">
            <h3><ChartSpline size={18} aria-hidden="true" />学期成绩趋势</h3>
            <div className="dashboard-legend" aria-label="成绩与排名图例">
              <span className="legend-term">本学期</span><span className="legend-cumulative">累计至本学期</span>
              {trend.some(point => point.majorRank !== null) &&
                <span className="legend-rank">专业排名<small>（累计加权，含通识）</small></span>}
            </div>
          </PanelHeading>
          <Suspense fallback={<ChartLoading />}>
            {loading ? <div className="chart-loading" /> : <GradeTrend points={trend} />}
          </Suspense>
        </Panel>
      </section>
      <GradeRankings history={dashboard.rankings} semesters={dashboard.semesters.map(s => s.termCode)}
        loading={loading} reload={reload} />
      <div className="dashboard-details">
        <Panel className="dashboard-courses">
          <PanelHeading as="div"><h3><NotebookText size={18} aria-hidden="true" />最近课程</h3><PageLink className="dashboard-link" href="/courses">全部课程<ArrowRight size={14} aria-hidden="true" /></PageLink></PanelHeading>
          {dashboard.recentCourses.length > 0 ? <TableFrame><DataTable aria-label="最近课程成绩"><thead><tr><th scope="col">{sharedRecentTerm ? "课程" : "课程 / 学期"}</th><th scope="col">成绩</th><th scope="col">学分</th></tr></thead><tbody>
            {dashboard.recentCourses.map((course) => <tr key={course.id}>
              <td><strong>{course.name}</strong>{!sharedRecentTerm && <small>{termLabel(course.termCode, course.termName)}</small>}</td>
              <td><span className="dashboard-course-score">{course.scoreText ?? "—"}</span></td><td>{course.credits.toFixed(1)}</td>
            </tr>)}
          </tbody></DataTable></TableFrame> : <div className="dashboard-no-data">{loading ? "正在读取课程…" : <>
            <p>{dashboard.weightedOnly ? "暂无计入加权的课程" : "暂无课程"}</p>
            <PageLink className="dashboard-link" href="/settings">{dashboard.weightedOnly ? "调整计算范围" : "配置账号"}</PageLink>
          </>}</div>}
        </Panel>
        <Panel>
          <PanelHeading as="div"><h3><CalendarRange size={18} aria-hidden="true" />学期摘要</h3><span className="dashboard-count">{!loading && `${dashboard.semesters.length} 学期`}</span></PanelHeading>
          {dashboard.semesters.length > 0 ? <div className="dashboard-semester-list">
            {dashboard.semesters.toReversed().map((semester) => <div className="dashboard-semester-row" key={semester.termCode}>
              <div><strong>{termLabel(semester.termCode, semester.termName)}</strong><small>{semester.completedCourseCount} 门课程 · {semester.includedCredits.toFixed(1)} 学分</small></div>
              <b>{score(semester.weightedAverage)}</b>
            </div>)}
          </div> : <p className="dashboard-no-data">{loading ? "正在读取学期…" : "暂无学期记录"}</p>}
        </Panel>
      </div>
    </div>
  );
}
