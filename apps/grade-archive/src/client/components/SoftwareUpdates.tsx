import { onRefresh } from "../startup";
import { Button, SettingsSection, Switch, useToast } from "./ui";
import { ArrowDownToLine, History, PackageCheck, RefreshCw, RotateCw } from "lucide-react";
import { VersionHistory } from "./VersionHistory";
import { useCallback, useEffect, useRef, useState } from "react";
import { getUpdateStatus, setAutoInstall, softwareUpdate, updateCache, type SoftwareStatus, type UpdateAction } from "../api";

function description(data: SoftwareStatus | null) {
  if (!data) return "暂未检查";
  if (data.phase === "checking") return "正在检查更新";
  if (data.phase === "installing") return data.rollbackTarget ? "正在回退到 v" + data.rollbackTarget : "正在安装 v" + data.ready;
  if (data.phase === "downloading") {
    const size = data.rollbackTarget ? data.rollbackSize : data.size;
    if (!size) return "正在核验 v" + (data.rollbackTarget ?? data.latest);
    const percent = Math.floor(100 * data.received / size);
    return "正在下载 v" + (data.rollbackTarget ?? data.latest) + " · " + percent + "%";
  }
  if (data.ready && data.ready === data.latest) return "已下载 v" + data.ready;
  if (data.latest) return "发现 v" + data.latest + " · " + (data.size / 1048576).toFixed(1) + " MB";
  if (data.error) return "检查未完成";
  return data.checkedAt ? "已是最新版本" : "暂未检查";
}

export function SoftwareUpdates() {
  const { begin, notify, dismissOperation } = useToast();
  const [status, setStatus] = useState(() => updateCache.read());
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const sequence = useRef(0);
  const pending = useRef<UpdateAction | null>(null);
  const installing = useRef<string | null>(null);
  const live = useRef(false);
  const busy = sending || (!!status && status.phase !== "idle");

  const first = useRef(true);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const next = await getUpdateStatus();
      if (!live.current || id !== sequence.current) return;
      updateCache.write(next);
      setStatus(next);
      if (installing.current && next.current !== installing.current) {
        window.location.reload();
        return;
      }
      if (next.phase === "installing") installing.current = next.current;
      if (next.phase !== "idle") {
        if (!pending.current && next.phase === "checking") return;
        if (!pending.current) pending.current = next.phase === "downloading"
          ? next.rollbackTarget ? "rollback/download" : "download"
          : next.rollbackTarget ? "rollback/install" : "install";
        notify({ operation: "software", kind: "loading", message: description(next) });
        return;
      }
      installing.current = null;
      if (pending.current || first.current) {
        first.current = false;
        if (pending.current) {
          if (pending.current === "rollback/download") setDownloadError(next.error ?? "");
          const message = pending.current === "rollback/download" && next.rollbackReady
            ? "已下载 v" + next.rollbackReady : description(next);
          notify({ operation: "software", kind: next.error ? "error" : "success", message: next.error || message });
        }
        pending.current = null;
      }
    } catch {
      if (live.current && id === sequence.current && !installing.current && (pending.current || first.current)) {
        notify({ operation: "software", kind: "error", message: "暂时无法读取更新状态" });
        first.current = false;
      }
    }
  }, [notify]);

  useEffect(() => {
    live.current = true;
    void refresh();
    return () => { live.current = false; ++sequence.current; if (pending.current || first.current) dismissOperation("software"); };
  }, [refresh, dismissOperation]);
  useEffect(() => {
    if (sending) return;
    const unsubscribe = onRefresh("Update", () => void refresh(), true);
    const timer = window.setInterval(() => void refresh(), busy || pending.current ? 850 : 60_000);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [busy, sending, refresh, status?.phase]);

  async function run(action: UpdateAction, target?: string) {
    if (busy) return;
    ++sequence.current;
    setSending(true);
    setDownloadError("");
    const message = action === "check" ? "正在检查更新"
      : action === "rollback/download" ? "正在下载 v" + target
      : action === "rollback/install" ? "正在回退到 v" + target
      : action === "download" ? "正在下载更新" : "正在启动安装";
    notify({ operation: "software", foreground: true, kind: "loading", message });
    try {
      await softwareUpdate(action, target ?? status?.ready ?? null);
      pending.current = action;
      if (action.endsWith("install")) installing.current = status?.current ?? null;
      await refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : "更新失败";
      if (action === "rollback/download") setDownloadError(message);
      notify({ operation: "software", kind: "error", message });
      await refresh();
    } finally { setSending(false); }
  }

  async function automatic(enabled: boolean) {
    if (busy) return;
    const finish = begin("automatic-update", "正在保存更新设置");
    const previous = status;
    if (status) setStatus({ ...status, autoInstall: enabled });
    ++sequence.current;
    setSending(true);
    try {
      const next = await setAutoInstall(enabled);
      updateCache.write(next);
      setStatus(next);
      finish(enabled ? "已开启自动安装" : "已关闭自动安装");
    } catch (e) {
      setStatus(previous);
      finish({ kind: "error", message: e instanceof Error ? e.message : "更新设置未保存" });
    } finally { setSending(false); }
  }

  const checked = status?.checkedAt && new Date(status.checkedAt).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const ready = status?.ready;
  const showVersion = ready && ready !== status?.latest;
  return <SettingsSection id="software-updates" title="软件更新" icon={PackageCheck}
    detail={<span>{status ? "当前版本 v" + status.current : "本机版本"}</span>}>
    <div className="update-controls">
      <div className="update-details">
        <strong aria-live="polite">{description(status)}</strong>
        {checked && <span>上次检查 {checked}</span>}
      </div>
      <Button disabled={busy} onClick={() => void run("check")}>
        <RefreshCw size={15} className={status?.phase === "checking" ? "spin" : ""} />检查更新
      </Button>
      <Button disabled={busy || !status?.latest || ready === status.latest} onClick={() => void run("download")}>
        <ArrowDownToLine size={15} />下载更新
      </Button>
      <Button variant={ready ? "primary" : "secondary"} disabled={busy || !ready} onClick={() => void run("install")}>
        <RotateCw size={15} className={status?.phase === "installing" ? "spin" : ""} />
        {showVersion ? "安装 v" + ready : "安装更新"}
      </Button>
    </div>
    {status?.latest && status.summary && <p className="update-summary">{status.summary}</p>}
    <div className="update-options">
      <Switch label="自动安装更新" checked={!!status?.autoInstall} disabled={!status || busy} onChange={enabled => void automatic(enabled)} />
      <Button disabled={!status} onClick={() => setHistory(true)}><History size={16} />更新简介与回退</Button>
    </div>
    {history && status && <VersionHistory status={status} busy={busy} error={downloadError}
      close={() => { setHistory(false); setDownloadError(""); }}
      download={version => void run("rollback/download", version)}
      install={version => { setHistory(false); void run("rollback/install", version); }} />}
  </SettingsSection>;
}
