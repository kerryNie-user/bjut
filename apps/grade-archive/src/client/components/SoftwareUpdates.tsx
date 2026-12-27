import { ArrowDownToLine, PackageCheck, RefreshCw, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getUpdateStatus, softwareUpdate, updateCache, type SoftwareStatus, type UpdateAction } from "../api";
import { SettingsSection } from "./SettingsSection";
import { useToast } from "./ToastProvider";
import { Button } from "./ui/Button";

function description(data: SoftwareStatus | null) {
  if (!data) return "暂未检查";
  if (data.phase === "checking") return "正在检查更新";
  if (data.phase === "installing") return "正在安装 v" + data.ready;
  if (data.phase === "downloading") {
    const percent = Math.floor(100 * data.received / Math.max(data.size, 1));
    return "正在下载 v" + data.latest + " · " + percent + "%";
  }
  if (data.ready && data.ready === data.latest) return "已下载 v" + data.ready;
  if (data.latest) return "发现 v" + data.latest + " · " + (data.size / 1048576).toFixed(1) + " MB";
  if (data.error) return "检查未完成";
  return data.checkedAt ? "已是最新版本" : "暂未检查";
}

export function SoftwareUpdates() {
  const { notify } = useToast();
  const [status, setStatus] = useState(() => updateCache.read());
  const [sending, setSending] = useState(false);
  const sequence = useRef(0);
  const pending = useRef<UpdateAction | null>(null);
  const installing = useRef<string | null>(null);
  const live = useRef(false);
  const busy = sending || (!!status && status.phase !== "idle");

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
      if (next.phase !== "idle") return;
      installing.current = null;
      if (pending.current) {
        notify(next.error ? { kind: "error", message: next.error }
          : { kind: "success", message: description(next) });
        pending.current = null;
      }
    } catch {
      // 安装期间服务会短暂离线，保持上一次的版本和进度。
    }
  }, [notify]);

  useEffect(() => {
    live.current = true;
    void refresh();
    return () => { live.current = false; ++sequence.current; };
  }, [refresh]);
  useEffect(() => {
    if (sending) return;
    const timer = window.setInterval(() => void refresh(), busy || pending.current ? 850 : 60_000);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [busy, sending, refresh, status?.phase]);

  async function run(action: UpdateAction) {
    if (busy) return;
    ++sequence.current;
    setSending(true);
    try {
      await softwareUpdate(action, status?.ready ?? null);
      pending.current = action;
      if (action === "install") installing.current = status?.current ?? null;
      await refresh();
    } catch (error) {
      notify({ kind: "error", message: error instanceof Error ? error.message : "更新失败" });
      await refresh();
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
        <span>{checked && "上次检查 " + checked + " · "}每天自动下载</span>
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
  </SettingsSection>;
}
