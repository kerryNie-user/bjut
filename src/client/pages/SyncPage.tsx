import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { useState } from "react";

import { getSyncRuns, startSync } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";

function displayTime(value: string | null): string { return value === null ? "--" : value.replace("T", " ").replace("Z", ""); }

export function SyncPage() {
  const { state, reload } = useApiQuery(getSyncRuns);
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function synchronize() {
    setSyncing(true); setActionError(null);
    try { await startSync(); reload(); }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)); reload(); }
    finally { setSyncing(false); }
  }

  if (state.status === "loading") return <div className="loading">正在读取同步记录...</div>;
  if (state.status === "error") return <div className="error-state" role="alert"><AlertTriangle /><div><strong>无法读取同步记录</strong><p>{state.error.message}</p></div></div>;

  const latest = state.data[0] ?? null;
  return <>
    <div className="command-row"><div>{latest?.status === "succeeded" ? <span className="success-state"><CheckCircle2 size={16} />最近同步成功 · {displayTime(latest.finishedAt)}</span> : <span className="muted-state">尚无成功同步记录</span>}</div><button className="primary-button" type="button" onClick={() => void synchronize()} disabled={syncing}><RefreshCw size={16} className={syncing ? "spin" : ""} />{syncing ? "正在同步" : "立即同步"}</button></div>
    {actionError ? <div className="error-banner" role="alert">{actionError}</div> : null}
    {latest?.status === "failed" ? <div className="error-banner" role="alert"><strong>{latest.errorCode}</strong><span>{latest.errorMessage}</span></div> : null}
    <section className="panel sync-panel"><div className="panel-heading"><h3>同步记录</h3><span>最近 100 次</span></div>
      <div className="table-wrap"><table><thead><tr><th>开始时间</th><th>结果</th><th>获取</th><th>新增</th><th>更新</th><th>错误</th></tr></thead><tbody>{state.data.length === 0 ? <tr><td colSpan={6} className="empty-cell">暂无同步记录</td></tr> : state.data.map((run) => <tr key={run.id}><td>{displayTime(run.startedAt)}</td><td><span className={`run-status ${run.status}`}>{run.status === "succeeded" ? "成功" : run.status === "failed" ? "失败" : "进行中"}</span></td><td>{run.fetchedCount}</td><td>{run.insertedCount}</td><td>{run.updatedCount}</td><td className="error-column">{run.errorCode ? `${run.errorCode} · ${run.errorMessage ?? ""}` : "--"}</td></tr>)}</tbody></table></div>
    </section>
  </>;
}
