import { Action, Panel, useToast } from "./ui";
import { BookOpen, LockKeyhole } from "lucide-react";
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getSettings, saveCredentials, snapshots, type SettingsDto } from "../api";
import { useLocation } from "react-router-dom";
import { pauseAutomaticAcademicSync } from "../academic-sync-policy";
import { AccountForm } from "./AccountForm";
import { connectWebVpn } from "./WebVpn";
import "./first-run.css";

function Welcome({ settings, finish }: { settings: SettingsDto; finish: () => void }) {
  const [username, setUsername] = useState(settings.username);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const { begin } = useToast();

  const [vpnUser, setVpnUser] = useState("");
  async function vpnLogin() {
    setBusy(true);
    const report = begin("webvpn", "请在学校窗口完成登录");
    try {
      await connectWebVpn(username.trim());
      setVpnUser(username.trim());
      report("WebVPN 已连接");
    } catch (error) {
      report({ kind: "error", message: error instanceof Error ? error.message : "WebVPN 连接失败" });
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    setBusy(true);
    const report = begin("login", "正在连接教务管理系统");
    try {
      await saveCredentials(username.trim(), password, true);
      snapshots.settings.write({ ...settings, username: username.trim(), hasPassword: true });
      report({ kind: "success", message: "教务已连接，成绩已同步" });
      finish();
    } catch (error) {
      report({ kind: "error", message: error instanceof Error ? error.message : "连接失败，请稍后重试" });
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return <main className="welcome">
    <Panel aria-labelledby="welcome-title">
      <div className="welcome-brand"><span className="brand-mark"><BookOpen size={23} aria-hidden="true" /></span>BJUT</div>
      <h1 id="welcome-title">连接教务管理系统</h1>
      <p>输入用户名和密码，首次连接将自动同步成绩。</p>
      <AccountForm service="academic" username={username} onUsername={setUsername}
        password={password} onPassword={setPassword} busy={busy} saved={false}
        submitLabel="连接并同步" onSubmit={() => void connect()} />
      <small><LockKeyhole size={14} aria-hidden="true" />MY 和校园网账号可在设置中另行填写。</small>
      <div className="welcome-options">
      <Action className="welcome-later" disabled={busy || !username.trim() || username.trim() === vpnUser} onClick={() => void vpnLogin()}>
        {vpnUser && vpnUser === username.trim() ? "WebVPN 已连接" : "校外登录"}
      </Action>
      <Action className="welcome-later" disabled={busy} onClick={() => window.location.assign("/example/")}>体验示例</Action>
      <Action className="welcome-later" disabled={busy} onClick={() => {
        pauseAutomaticAcademicSync({ code: "MISSING_CREDENTIALS" });
        finish();
      }}>稍后设置</Action></div>
    </Panel>
  </main>;
}

export const FirstVisit = createContext(false);

// 从首页首次进入时先确认本机账号，已有快照可立即显示。直接访问设置等页面仍保留原入口。
export function FirstRun({ children }: { children: ReactNode }) {
  const landing = useRef(window.location.pathname === "/");
  const { pathname } = useLocation();
  const [waiting, setWaiting] = useState(() => landing.current && !snapshots.settings.read()?.hasPassword && !snapshots.dashboard.read());
  const [slowRequest, setSlowRequest] = useState<AbortController | null>(null);
  const [firstVisit, setFirstVisit] = useState(false);
  const [setup, setSetup] = useState<SettingsDto | null>(null);
  useEffect(() => {
    if (!landing.current) return;
    if (pathname !== "/") {
      landing.current = false;
      setWaiting(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    // On a cold start, let the user bypass a slow password store without
    // starting background requests before we know whether setup is needed.
    const reveal = window.setTimeout(() => setSlowRequest(controller), 350);
    void getSettings(controller.signal).then(settings => {
      if (!active || controller.signal.aborted || window.location.pathname !== "/") return;
      snapshots.settings.write(settings);
      if (!settings.username || !settings.hasPassword) setSetup(settings);
    }).catch(() => { /* 本地服务暂不可用时，仍可查看缓存。 */ })
      .finally(() => {
        window.clearTimeout(reveal);
        if (active) { setSlowRequest(null); setWaiting(false); }
      });
    return () => { active = false; controller.abort(); window.clearTimeout(reveal); };
  }, [pathname]);

  if (waiting) return <main className="welcome" aria-busy={!slowRequest}>
    <div className="welcome-loading">
      <span className="brand-mark"><BookOpen /></span>
      {slowRequest && <>
        <span role="status">正在读取本机账号…</span>
        <Action className="welcome-later" onClick={() => slowRequest.abort()}>先进入首页</Action>
      </>}
    </div>
  </main>;
  if (setup) return <Welcome settings={setup} finish={() => {
    setFirstVisit(!setup.username && !snapshots.dashboard.read());
    setSetup(null);
  }} />;
  return <FirstVisit.Provider value={firstVisit}>{children}</FirstVisit.Provider>;
}
