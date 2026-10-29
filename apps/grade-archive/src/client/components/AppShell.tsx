import { useEffect, useState } from "react";
import { getSyncRuns } from "../api";
import { LearningProgress } from './LearningProgress';
import { BookOpen, TableProperties, CalendarDays, Database, LayoutDashboard, Settings, Wifi } from "lucide-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

import { useNetworkStatus } from "../hooks/useNetworkStatus";
import "../network-status.css";

const navigation = [
  { to: "/", label: "总览", icon: LayoutDashboard },
  { to: "/courses", label: "成绩明细", icon: TableProperties },
  { to: "/timetable", label: "课表", icon: CalendarDays },
  { to: "/learning", label: "学习通资料", icon: BookOpen },
  { to: "/network", label: "网络", icon: Wifi },
  { to: "/settings", label: "设置", icon: Settings },
] as const;

const titles: Readonly<Record<string, string>> = {
  "/": "成绩总览",
  "/courses": "成绩明细",
  "/timetable": "课表",
  "/network": "网络连接",
  "/learning": "学习通资料",
  "/settings": "设置",
};

const networkLabels = {
  online: "已联网",
  captive: "等待认证",
  unknown: "状态未知",
} as const;

function NetworkStatus() {
  const { state } = useNetworkStatus();
  const tone = state.status === "success" ? state.data.state : state.status;
  const label = state.status === "loading" ? "检查中" : state.status === "error" ? "状态不可用" : networkLabels[state.data.state];
  return <div className={`network-status ${tone}`} role="status" aria-label="网络状态"><i />{label}</div>;
}

function AcademicStatus() {
  const [state,setState]=useState('waiting');
  useEffect(()=>{const update=(event:Event)=>setState((event as CustomEvent<string>).detail);window.addEventListener('bjut:academic-status',update);return()=>window.removeEventListener('bjut:academic-status',update);},[]);
  useEffect(()=>{let alive=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const runs=await getSyncRuns();if(alive)setState(runs[0]?.status??'waiting');}catch{if(alive)setState('failed');}finally{if(alive)timer=setTimeout(poll,5000);}};void poll();return()=>{alive=false;clearTimeout(timer);};},[]);
  const color=state==='succeeded'?'green':state==='failed'?'red':'yellow';
  return <div className={`academic-status ${color}`} role="status" aria-label="教务连接状态"><i/>{state==='succeeded'?'教务已连接':state==='failed'?'教务未连接':state==='running'?'教务连接中':'教务待连接'}</div>;
}

export function AppShell() {
  const location = useLocation();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><Database size={19} aria-hidden="true" /><h1>BJUT</h1></div>
        <nav aria-label="主导航">
          {navigation.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"}>
              <Icon size={17} aria-hidden="true" /><span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <h2>{titles[location.pathname] ?? "BJUT"}</h2>
          <div className="top-status"><div id="operation-status" /><LearningProgress /><AcademicStatus /><NetworkStatus /></div>
        </header>
        <div className="page"><Outlet /></div>

      </div>
    </div>
  );
}
