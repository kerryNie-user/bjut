import { Suspense, useEffect, useState } from "react";
import { getSyncRuns } from "../api";
import { LearningProgress } from './LearningProgress';
import { BookOpen, TableProperties, CalendarDays, ClipboardList, LayoutDashboard, Mail, Settings, Wifi } from "lucide-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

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
      { to: "/exams", label: "考试安排", icon: ClipboardList },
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
  "/": "成绩总览",
  "/courses": "成绩明细",
  "/timetable": "课表",
  "/exams": "考试安排",
  "/mail": "MY 邮箱",
  "/network": "网络连接",
  "/learning": "学习通资料",
  "/settings": "设置",
};

function NetworkStatus() {
  const { state } = useNetworkStatus();
  const tone = state.status === "success" ? (state.data.error ? "error" : state.data.state === "unknown" && state.data.checking ? "loading" : state.data.state) : state.status;
  const label = state.status === "loading" ? "检查中" : state.status === "error" ? "状态不可用" : networkLabel(state.data);
  return <div className={`network-status ${tone}`} role="status" aria-label="网络状态"><i />{label}</div>;
}

function AcademicStatus() {
  const [state,setState]=useState('waiting');
  useEffect(()=>{const update=(event:Event)=>setState((event as CustomEvent<string>).detail);window.addEventListener('bjut:academic-status',update);return()=>window.removeEventListener('bjut:academic-status',update);},[]);
  useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const runs=await getSyncRuns();if(alive)setState(runs[0]?.status??'waiting');}catch{if(alive)setState('failed');}finally{if(alive)timer=setTimeout(poll,5000);}};void poll();return()=>{alive=false;clearTimeout(timer);};},[]);
  const color=state==='succeeded'?'green':state==='failed'?'red':'yellow';
  return <div className={`academic-status ${color}`} role="status" aria-label="教务同步状态"><i/>{state==='succeeded'?'上次教务同步成功':state==='failed'?'上次教务同步失败':state==='running'?'教务同步中':'尚无教务同步记录'}</div>;
}

export function AppShell() {
  const location = useLocation();
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><BookOpen size={21} aria-hidden="true" /></span><h1>BJUT</h1></div>
        <nav aria-label="主导航">
          {navigationGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <span className="nav-group-label">{group.label}</span>
              {group.items.map(({ to, label, icon: Icon }) => (
                <NavLink key={to} to={to} end={to === "/"}>
                  <Icon size={18} aria-hidden="true" /><span>{label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-status" aria-label="连接状态">
          <span className="sidebar-status-label">连接状态</span>
          <NetworkStatus />
          <AcademicStatus />
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <h2>{titles[location.pathname] ?? "BJUT"}</h2>
          <div className="top-status"><div id="operation-status" /><LearningProgress /></div>
        </header>
        <main className="page" id="main-content" tabIndex={-1}><Suspense fallback={<div className="loading">正在加载页面…</div>}><Outlet /></Suspense></main>
      </div>
    </div>
  );
}
