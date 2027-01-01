import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { ApiError, campusRequest } from "../api";
import { routeChanged } from "../hooks/useCampusLink";
import { Button, Switch, useToast } from "./ui";
import { example, tourPreview } from "../runtime";
import "./webvpn.css";

const vpn = z.object({ state: z.enum(["idle", "direct", "connected", "expired", "offline"]) });
type State = z.infer<typeof vpn>["state"];
type Action = "connect" | "disable" | "enable" | "disconnect";
const labels = { idle: "未登录", direct: "直连", connected: "已登录", expired: "已过期", offline: "暂不可用" };
const pending = { connect: "请在学校窗口完成登录", disable: "正在切换直连", enable: "正在连接 WebVPN", disconnect: "正在清除登录" };
const description = { direct: "已切换直连", connected: "WebVPN 已就绪", idle: "已清除本机 WebVPN 登录", expired: "WebVPN 需重新登录", offline: "WebVPN 暂不可用" };
export const connectWebVpn = (username?: string) =>
  campusRequest("/api/webvpn/connect", username ? { username } : {}, vpn);

const Context = createContext<{ state: State | undefined; action: Action | null; run: (action: Action) => void; revision: number } | null>(null);
export const useRouteRevision = () => useContext(Context)?.revision ?? 0;
const routed = (state?: State) => !!state && state !== "idle" && state !== "direct";

// The service maintains the session. Tabs share its status, never its ticket.
export function WebVpnProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>();
  const [action, setAction] = useState<Action | null>(null);
  const [revision, bump] = useState(0);
  const { begin, notify } = useToast();
  const latest = useRef<State | undefined>(undefined);
  const sequence = useRef(0);
  const pendingAction = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);

  function apply(next: State, manual: boolean) {
    const old = latest.current;
    latest.current = next;
    setState(next);
    if (manual || (old && (routed(old) !== routed(next) || (next === "connected" && next !== old)))) {
      window.dispatchEvent(new Event(routeChanged));
      bump(n => n + 1);
    }
    if (!manual && next === "expired" && old !== next) {
      notify({ operation: "webvpn", kind: "error", message: description.expired, action: { href: "/network", label: "去登录" } });
    }
  }

  useEffect(() => {
    if (example) return;
    let active = true;
    const check = async () => {
      if (!active || pendingAction.current || document.hidden) return;
      const id = ++sequence.current;
      try {
        const next = await campusRequest("/api/webvpn/status", {}, vpn);
        if (active && id === sequence.current) apply(next.state, false);
      } catch {
        // Other service requests already report local connectivity failures.
      }
    };
    const reset = () => {
      latest.current = undefined;
      setState(undefined);
      void check();
    };
    const changes = typeof BroadcastChannel === "function" ? new BroadcastChannel(routeChanged) : null;
    channel.current = changes;
    if (changes) changes.onmessage = check;
    queueMicrotask(() => void check());
    const clock = window.setInterval(check, 60_000);
    window.addEventListener("bjut:account-changed", reset);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      ++sequence.current;
      window.clearInterval(clock);
      changes?.close();
      window.removeEventListener("bjut:account-changed", reset);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [notify]);

  async function run(action: Action) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    const id = ++sequence.current;
    setAction(action);
    const finish = begin("webvpn", pending[action]);
    try {
      let next;
      if (action === "connect") next = await connectWebVpn();
      else if (action === "disconnect") next = await campusRequest("/api/webvpn/disconnect", {}, vpn);
      else {
        try {
          next = await campusRequest("/api/webvpn/switch", { enabled: action === "enable" }, vpn);
        } catch (error) {
          if (action !== "enable" || !(error instanceof ApiError) || error.code !== "WEBVPN_EXPIRED") throw error;
          next = await connectWebVpn();
        }
      }
      if (id !== sequence.current) { finish(); return; }
      apply(next.state, true);
      channel.current?.postMessage("refresh");
      if (next.state === "expired" || next.state === "offline") {
        finish({ kind: "error", message: description[next.state] });
      } else finish(description[next.state]);
    } catch (e) {
      finish({ kind: "error", message: e instanceof Error ? e.message : "WebVPN 连接失败" });
    } finally {
      pendingAction.current = false;
      setAction(null);
    }
  }
  return <Context.Provider value={{ state, action, run, revision }}>{children}</Context.Provider>;
}

export function WebVpn() {
  const connection = useContext(Context);
  if (!connection || (example && !tourPreview)) return null;
  const { state, action, run } = connection;
  const busy = action !== null;
  const checked = busy ? action === "enable" || action === "connect" : routed(state);
  return (
    <div className="vpn-controls">
      <Switch label="校外自动使用 WebVPN" checked={checked} disabled={example || busy || !state}
        onChange={enabled => run(enabled ? (state === "direct" ? "enable" : "connect") : "disable")} />
      <span className="vpn-state" data-state={busy ? undefined : state}>{busy ? (action === "connect" ? "等待登录" : "切换中") : state && labels[state]}</span>
      {state === "expired" && <Button disabled={busy} onClick={() => run("connect")}>重新登录</Button>}
      {state === "offline" && <Button disabled={busy} onClick={() => run("enable")}>重试</Button>}
      {state === "direct" && <Button disabled={busy} onClick={() => run("disconnect")}>清除登录</Button>}
    </div>
  );
}
