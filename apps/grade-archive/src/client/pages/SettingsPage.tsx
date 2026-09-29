import { LearningAccountSettings } from '../components/LearningAccountSettings';
import { Eye, EyeOff, Download, Globe2, KeyRound, RefreshCw, RotateCw, Save, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { getSettings, getSyncRuns, restartService, saveCredentials, saveLocalDomain, saveSyncSettings, saveWeightedOnly, startSync, uploadGrades, type SyncRunDto } from "../api";
import { useToast } from "../components/ToastProvider";
import { useApiQuery } from "../hooks/useApiQuery";
import "../settings.css";

export function SettingsPage() {
  const { state, reload } = useApiQuery(getSettings);
  const syncRuns = useApiQuery(getSyncRuns);
  const { notify } = useToast();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [syncTime, setSyncTime] = useState("08:30");
  const [baseUrl, setBaseUrl] = useState("https://jwglxt.bjut.edu.cn/");
  const [weightedOnly, setWeightedOnly] = useState(false);
  const [localDomain, setLocalDomain] = useState("bjut.com");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const initialized = useRef(false);
  const savedSyncSettings = useRef<{ syncTime: string; baseUrl: string } | null>(null);
  const savedLocalDomain = useRef<string | null>(null);

  useEffect(() => {
    if (state.status !== "success") return;
    if (initialized.current) return;
    initialized.current = true;
    setUsername(state.data.username);
    setSyncTime(state.data.syncTime);
    setBaseUrl(state.data.baseUrl);
    setWeightedOnly(state.data.weightedOnly);
    setLocalDomain(state.data.localDomain);
    savedSyncSettings.current = { syncTime: state.data.syncTime, baseUrl: state.data.baseUrl };
    savedLocalDomain.current = state.data.localDomain;
  }, [state]);

  async function action(name: string, operation: () => Promise<string>, refresh = true) {
    setBusy(name);
    try {
      const message = await operation();
      notify({ kind: "success", message });
      if (refresh) reload();
    }
    catch (caught) { notify({ kind: "error", message: caught instanceof Error ? caught.message : String(caught) }); }
    finally { setBusy(null); }
  }

  function changeWeightedOnly(next: boolean) {
    setWeightedOnly(next);
    void action("weightedOnly", async () => {
      await saveWeightedOnly(next);
      return next ? "已只显示最终加权课程" : "已显示全部课程";
    }, false);
  }

  function synchronizeNow() {
    void action("connect", async () => {
      const result = await startSync();
      await syncRuns.reload();
      return `联网成功，已同步 ${result.fetchedCount} 门课程`;
    }, false);
  }

  function submitCredentials() {
    const next = { username: username.trim(), password };
    if (busy !== null || !next.username || !next.password) return;
    void action("credentials", async () => {
      await saveCredentials(next.username, next.password);
      setPassword((current) => current === next.password ? "" : current);
      setShowPassword(false);
      return "凭据已安全保存，后台正在尝试连接教务系统";
    });
  }

  useEffect(() => {
    const saved = savedSyncSettings.current;
    if (saved === null || (saved.syncTime === syncTime && saved.baseUrl === baseUrl)) return;
    const timeout = window.setTimeout(() => {
      const next = { syncTime, baseUrl };
      void action("sync", async () => {
        await saveSyncSettings(next.syncTime, next.baseUrl);
        savedSyncSettings.current = next;
        return "同步设置已保存";
      }, false);
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [baseUrl, syncTime]);

  useEffect(() => {
    const next = localDomain.trim().toLowerCase();
    if (savedLocalDomain.current === null || next.length === 0 || savedLocalDomain.current === next) return;
    const timeout = window.setTimeout(() => {
      void action("localDomain", async () => {
        await saveLocalDomain(next);
        savedLocalDomain.current = next;
        setLocalDomain((current) => current.trim().toLowerCase() === next ? next : current);
        return "本地域名已保存，重启服务后生效";
      }, false);
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [localDomain]);

  async function restartLocalService() {
    setBusy("restart");
    try {
      const domain = localDomain.trim().toLowerCase();
      if (savedLocalDomain.current !== domain) {
        await saveLocalDomain(domain);
        savedLocalDomain.current = domain;
        setLocalDomain(domain);
      }
      const result = await restartService();
      notify({ kind: "success", message: `服务重启已受理，新地址：${result.url}` });
      window.setTimeout(() => window.location.replace(new URL("/settings", `${result.url}/`).href), 0);
    } catch (caught) {
      notify({
        kind: "error",
        message: caught instanceof Error ? caught.message : String(caught),
        action: { label: "故障恢复", href: "http://127.0.0.1:4319/settings" },
      });
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    const timer = window.setInterval(syncRuns.reload, 5000);
    return () => window.clearInterval(timer);
  }, [syncRuns.reload]);

  const latestSync: SyncRunDto | null = syncRuns.state.status === "success" ? syncRuns.state.data[0] ?? null : null;
  const syncStatus = latestSync === null
    ? (state.status === "success" && state.data.hasPassword ? "等待自动连接" : "尚未配置账号")
    : latestSync.status === "running"
      ? "正在连接教务系统"
      : latestSync.status === "succeeded"
        ? `最近连接成功：${latestSync.fetchedCount} 门课程`
        : `连接失败：${latestSync.errorMessage ?? latestSync.errorCode ?? "未知错误"}`;

  if (state.status === "loading") return <div className="loading">正在读取设置...</div>;
  if (state.status === "error") return <div className="error-banner" role="alert">{state.error.message}</div>;

  return <div className="settings-stack">
    <section className="panel settings-section"><div className="settings-heading"><KeyRound size={18} /><div><h3>教务凭据</h3><span>{state.data.hasPassword ? "密码已配置" : "尚未配置密码"}</span></div></div>
      <form className="settings-form credentials-form" onSubmit={(event) => { event.preventDefault(); submitCredentials(); }}><label><span>教务账号</span><input aria-label="教务账号" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label><label><span>教务密码</span><span className="password-input"><input aria-label="教务密码" type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" placeholder={state.data.hasPassword ? "输入新密码以更新" : "输入密码"} required /><button className="password-toggle" type="button" aria-label={showPassword ? "隐藏密码" : "显示密码"} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <Eye size={17} /> : <EyeOff size={17} />}</button></span></label><div className="form-actions"><button className="primary-button" type="submit" disabled={busy !== null || !username.trim() || !password}><Save size={15} />{busy === "credentials" ? "正在保存" : "保存凭据"}</button></div></form>
    </section>
    <LearningAccountSettings />
    <section className="panel settings-section"><div className="settings-heading"><Save size={18} /><div><h3>自动同步</h3><span>后台每日连接教务系统</span></div></div>
      <div className="sync-status-row"><div className={`sync-status ${latestSync?.status ?? "idle"}`} aria-live="polite">{syncStatus}</div><button className="primary-button" type="button" disabled={busy !== null || !state.data.hasPassword} onClick={synchronizeNow}><RefreshCw size={15} className={busy === "connect" ? "spin" : ""} />{busy === "connect" ? "正在联网" : "立即联网同步"}</button></div>
      <div className="settings-form"><label><span>每日同步时间</span><input type="time" value={syncTime} onChange={(event) => setSyncTime(event.target.value)} required /></label><label className="wide-field"><span>教务系统地址</span><input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required /></label><label className="settings-check"><input type="checkbox" checked={weightedOnly} disabled={busy !== null} onChange={(event) => changeWeightedOnly(event.target.checked)} />只看计入最终加权</label></div>
    </section>
    <section className="panel settings-section"><div className="settings-heading"><Globe2 size={18} /><div><h3>本地访问</h3><span>重启后访问 http://{localDomain.trim().toLowerCase()}</span></div></div>
      <div className="settings-form local-domain-form"><label><span>本地域名</span><input aria-label="本地域名" type="text" value={localDomain} disabled={busy === "localDomain"} onChange={(event) => setLocalDomain(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label><div className="form-actions"><button className="secondary-button" type="button" disabled={busy !== null || localDomain.trim().length === 0} onClick={() => void restartLocalService()}><RotateCw className={busy === "restart" ? "spin" : undefined} size={15} />重启服务</button></div></div>
    </section>
    <section className="panel settings-section"><div className="settings-heading"><Upload size={18} /><div><h3>数据</h3><span>导入与备份</span></div></div>
      <div className="data-actions"><label className="file-picker"><input type="file" accept=".csv,.xlsx,.xls" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /><span>{file?.name ?? "选择 Excel 或 CSV"}</span></label><button className="secondary-button" type="button" disabled={busy !== null || file === null} onClick={() => void action("import", async () => { if (file === null) throw new Error("请选择要导入的文件"); const count = await uploadGrades(file); setFile(null); return `已导入 ${count} 条课程记录`; })}><Upload size={15} />导入</button><a className="secondary-button" href="/api/export/courses.csv"><Download size={15} />导出 CSV</a><a className="secondary-button" href="/api/export/backup.json"><Download size={15} />完整备份</a></div>
    </section>
  </div>;
}
