import { BookOpen, Database, LayoutDashboard, RefreshCw, Settings } from "lucide-react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

const navigation = [
  { to: "/", label: "总览", icon: LayoutDashboard },
  { to: "/courses", label: "课程历史", icon: BookOpen },
  { to: "/sync", label: "同步记录", icon: RefreshCw },
  { to: "/settings", label: "设置", icon: Settings },
] as const;

const titles: Readonly<Record<string, string>> = {
  "/": "成绩总览",
  "/courses": "课程历史",
  "/sync": "同步记录",
  "/settings": "设置",
};

export function AppShell() {
  const location = useLocation();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><Database size={19} aria-hidden="true" /><h1>成绩档案</h1></div>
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
          <h2>{titles[location.pathname] ?? "成绩档案"}</h2>
          <div className="local-status"><i />仅本机</div>
        </header>
        <div className="page"><Outlet /></div>
      </div>
    </div>
  );
}
