import { Download, KeyRound, Save, Trash2, Upload } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { clearCredentials, getSettings, saveCredentials, saveSettings, uploadGrades } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";

export function SettingsPage() {
  const { state, reload } = useApiQuery(getSettings);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [syncTime, setSyncTime] = useState("08:30");
  const [baseUrl, setBaseUrl] = useState("https://jwglxt.bjut.edu.cn/");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (state.status !== "success") return;
    setUsername(state.data.username);
    setSyncTime(state.data.syncTime);
    setBaseUrl(state.data.baseUrl);
  }, [state]);

  async function action(name: string, operation: () => Promise<void>) {
    setBusy(name); setMessage(null); setError(null);
    try { await operation(); reload(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(null); }
  }

  function submitCredentials(event: FormEvent) {
    event.preventDefault();
    void action("credentials", async () => {
      await saveCredentials(username, password);
      setPassword(""); setMessage("凭据已保存到 macOS 钥匙串");
    });
  }

  function submitSettings(event: FormEvent) {
    event.preventDefault();
    void action("settings", async () => { await saveSettings(syncTime, baseUrl); setMessage("同步设置已保存"); });
  }

  if (state.status === "loading") return <div className="loading">正在读取设置...</div>;
  if (state.status === "error") return <div className="error-banner" role="alert">{state.error.message}</div>;

  return <div className="settings-stack">
    {message ? <div className="success-banner" role="status">{message}</div> : null}
    {error ? <div className="error-banner" role="alert">{error}</div> : null}
    <section className="panel settings-section"><div className="settings-heading"><KeyRound size={18} /><div><h3>教务凭据</h3><span>{state.data.hasPassword ? "密码已配置" : "尚未配置密码"}</span></div></div>
      <form className="settings-form" onSubmit={submitCredentials}><label><span>教务账号</span><input aria-label="教务账号" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label><label><span>教务密码</span><input aria-label="教务密码" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" placeholder={state.data.hasPassword ? "输入新密码以更新" : "输入密码"} required /></label><div className="form-actions"><button className="primary-button" disabled={busy !== null}><Save size={15} />保存凭据</button><button className="danger-button" type="button" disabled={busy !== null || !state.data.hasPassword} onClick={() => void action("delete", async () => { await clearCredentials(); setMessage("凭据已清除"); })}><Trash2 size={15} />清除</button></div></form>
    </section>
    <section className="panel settings-section"><div className="settings-heading"><Save size={18} /><div><h3>同步设置</h3><span>本地后台任务</span></div></div>
      <form className="settings-form" onSubmit={submitSettings}><label><span>每日同步时间</span><input type="time" value={syncTime} onChange={(event) => setSyncTime(event.target.value)} required /></label><label className="wide-field"><span>教务系统地址</span><input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required /></label><div className="form-actions"><button className="primary-button" disabled={busy !== null}><Save size={15} />保存设置</button></div></form>
    </section>
    <section className="panel settings-section"><div className="settings-heading"><Upload size={18} /><div><h3>数据</h3><span>导入与备份</span></div></div>
      <div className="data-actions"><label className="file-picker"><input type="file" accept=".csv,.xlsx,.xls" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /><span>{file?.name ?? "选择 Excel 或 CSV"}</span></label><button className="secondary-button" type="button" disabled={busy !== null || file === null} onClick={() => void action("import", async () => { if (file === null) return; const count = await uploadGrades(file); setMessage(`已导入 ${count} 条课程记录`); setFile(null); })}><Upload size={15} />导入</button><a className="secondary-button" href="/api/export/courses.csv"><Download size={15} />导出 CSV</a><a className="secondary-button" href="/api/export/backup.json"><Download size={15} />完整备份</a></div>
    </section>
  </div>;
}
