import { Anchor, NavLink, NoticeSlot, PageLink } from "./ui";
import { isSchedule, ScheduleViews } from "./ScheduleViews";
import { timetableMotion } from "../timetable-motion";
import { example } from "../runtime";
import { ExampleBadge } from "./ExampleBadge";
import { UsageGuide } from "./UsageGuide";
import { useCallback, useEffect, useState } from "react";
import { getSyncRuns, snapshots } from "../api";
import { PageTransition } from "./PageTransition";
import { LearningProgress } from './LearningProgress';
import { BookOpen, DoorOpen, TableProperties, CalendarDays, LayoutDashboard, Mail, Settings, Wifi } from "lucide-react";
import { useOutlet, useLocation } from "react-router-dom";

import { useNetworkStatus } from "../hooks/useNetworkStatus";
import "../network-status.css";
import { networkLabel } from "../network-presentation";
import "../shell.css";

const navigationGroups = [
  {
    label: "学习",
    items: [
      { to: "/", label: "总览", icon: LayoutDashboard },
      { to: "/courses", label: "成绩明细", icon: TableProperties },
      { to: "/timetable", label: "课表", icon: CalendarDays },
      { to: "/classrooms", label: "空教室", icon: DoorOpen },
      { to: "/learning", label: "学习通资料", icon: BookOpen },
    ],
  },
  {
    label: "工具",
    items: [
      { to: "/mail", label: "邮箱", icon: Mail },
      { to: "/network", label: "网络", icon: Wifi },
      { to: "/settings", label: "设置", icon: Settings },
    ],
  },
] as const;

const titles: Readonly<Record<string, string>> = {
  "/": "总览",
  "/courses": "成绩明细",
  "/timetable": "课表",
  "/classrooms": "空教室",
  "/mail": "MY 邮箱",
  "/network": "网络连接",
  "/learning": "学习通资料",
  "/settings": "设置",
};

function NetworkStatus() {
  const { state } = useNetworkStatus();
  const tone = state.status === "success" ? (state.data.error ? "error" : state.data.cached ? "loading" : state.data.state === "unknown" && state.data.checking ? "loading" : state.data.state) : state.status;
  const label = state.status === "loading" ? "检查中" : state.status === "error" ? "状态不可用" : networkLabel(state.data);
  return <div className="network-status" data-tone={tone} role="status" aria-label="网络状态"><i />{label}</div>;
}

const academicStates = {
  succeeded: ["green", "上次教务同步成功"],
  failed: ["red", "上次教务同步失败"],
  running: ["yellow", "教务同步中"],
  waiting: ["yellow", "尚无教务同步记录"],
} as const;

function AcademicStatus() {
  const [state, setState] = useState<keyof typeof academicStates>(() => snapshots.syncStatus.read() ?? "waiting");
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    function update(event: Event) {
      setState((event as CustomEvent<keyof typeof academicStates>).detail);
    }
    async function poll() {
      try {
        const latest = (await getSyncRuns())[0]?.status;
        if (alive) {
          if (latest) snapshots.syncStatus.write(latest);
          else snapshots.syncStatus.remove();
          setState(latest ?? "waiting");
        }
      } catch { /* Keep the last known sync state while the local API reconnects. */ }
      finally { if (alive) timer = setTimeout(poll, 5000); }
    }
    window.addEventListener("bjut:academic-status", update);
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener("bjut:academic-status", update);
    };
  }, []);
  const [tone, label] = academicStates[state];
  return <div className="academic-status" data-tone={tone} role="status" aria-label="教务同步状态"><i />{label}</div>;
}

export function AppShell() {
  const location = useLocation();
  const outlet = useOutlet();
  const [visiblePage, setVisiblePage] = useState(location.pathname);
  const schedule = isSchedule(visiblePage);
  useEffect(()=>{
    if(visiblePage!==location.pathname||!["#home-layout","#reminders"].includes(location.hash))return;
    const frame=window.requestAnimationFrame(()=>document.getElementById(location.hash.slice(1))?.scrollIntoView({block:"center"}));
    return ()=>window.cancelAnimationFrame(frame);
  },[visiblePage,location.pathname,location.hash]);
  const activate = useCallback((path: string) => {
    setVisiblePage(path);
    document.documentElement.scrollTop = 0;
  }, []);
  return (
    <div className="app-shell">
      <Anchor className="skip-link" href="#page-title">跳到主要内容</Anchor>
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><BookOpen size={21} aria-hidden="true" /></span><h1>BJUT</h1></div>
        <nav aria-label="主导航">
          {navigationGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <span className="nav-group-label">{group.label}</span>
              {group.items.map(({ to, label, icon: Icon }) => to === "/timetable" ? (
                <PageLink key={to} href={to} className={isSchedule(location.pathname) ? "active" : undefined}
                  aria-current={isSchedule(location.pathname) ? "page" : undefined}>
                  <Icon size={18} aria-hidden="true" /><span>{label}</span>
                </PageLink>
              ) : (
                <NavLink key={to} to={to} end={to === "/"}>
                  <Icon size={18} aria-hidden="true" /><span>{label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <NoticeSlot className="sidebar-notices" />
        <div className="sidebar-status" aria-label="连接状态">
          <span className="sidebar-status-label">连接状态</span>
          <NetworkStatus />
          <AcademicStatus />
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <h2 id="page-title" tabIndex={-1}>{schedule ? "课表" : titles[visiblePage] ?? "BJUT"}</h2>
          <UsageGuide settings={visiblePage === "/settings"} />
          {schedule && <ScheduleViews current={isSchedule(location.pathname) ? location.pathname : visiblePage} />}
          {example ? <ExampleBadge /> : <LearningProgress />}
          <NoticeSlot className="header-notices" />
        </header>
        <main className="page" id="main-content" aria-labelledby="page-title">
          <PageTransition name={location.pathname} onActivate={activate} motion={timetableMotion}>{outlet}</PageTransition>
        </main>
      </div>
    </div>
  );
}
