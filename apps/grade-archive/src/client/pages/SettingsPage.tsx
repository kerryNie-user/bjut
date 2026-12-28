import { Button, ControlLabel, ErrorState, Input, SettingsSection, Switch, TimeField, useToast } from "../components/ui";
import { ReminderSettings } from "../components/ReminderSettings";
import { HomeLayoutSettings } from "../components/HomeLayoutSettings";
import { SoftwareUpdates } from "../components/SoftwareUpdates";
import { AccountForm } from "../components/AccountForm";
import { LearningAccountSettings } from '../components/LearningAccountSettings';
import { Globe2, KeyRound, RefreshCw, RotateCw, Clock3 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { getSettings, snapshots, restartService, saveCredentials, saveLocalDomain, saveSyncSettings, saveWeightedOnly, startSync } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";
import "../settings.css";

export function SettingsPage() {
  const { state, reload } = useApiQuery(getSettings, snapshots.settings);
  const { notify } = useToast();
  const initial = state.status === "success" ? state.data : null;
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState("");
  const [syncTime, setSyncTime] = useState(initial?.syncTime ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [weightedOnly, setWeightedOnly] = useState(initial?.weightedOnly ?? false);
  const [localDomain, setLocalDomain] = useState(initial?.localDomain ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const edited = useRef(new Set<"username" | "sync" | "weightedOnly" | "domain">());
  const savedSyncSettings = useRef<{ syncTime: string; baseUrl: string } | null>(null);
  const savedLocalDomain = useRef<string | null>(null);

  // An incoming refresh may update untouched fields, never an edit in progress.
  useLayoutEffect(() => {
    if (state.status !== "success") return;
    const data = state.data;
    if (!edited.current.has("username")) setUsername(data.username);
    if (!edited.current.has("weightedOnly")) setWeightedOnly(data.weightedOnly);
    if (!edited.current.has("sync")) {
      setSyncTime(data.syncTime);
      setBaseUrl(data.baseUrl);
      savedSyncSettings.current = { syncTime: data.syncTime, baseUrl: data.baseUrl };
    }
    if (!edited.current.has("domain")) {
      setLocalDomain(data.localDomain);
      savedLocalDomain.current = data.localDomain;
    }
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

  function updateCache(patch: Partial<Awaited<ReturnType<typeof getSettings>>>) {
    const previous = snapshots.settings.read();
    if (previous) snapshots.settings.write({ ...previous, ...patch });
  }

  function changeWeightedOnly(next: boolean) {
    edited.current.add("weightedOnly");
    setWeightedOnly(next);
    void action("weightedOnly", async () => {
      try { await saveWeightedOnly(next); }
      catch (error) { setWeightedOnly(!next); throw error; }
      updateCache({ weightedOnly: next });
      return next ? "已只显示最终加权课程" : "已显示全部课程";
    }, false);
  }

  function synchronizeNow() {
    void action("connect", async () => {
      const result = await startSync();
      return `联网成功，已同步 ${result.fetchedCount} 门课程`;
    }, false);
  }

  function submitCredentials() {
    const next = { username: username.trim(), password };
    if (busy !== null || !next.username || !next.password) return;
    void action("credentials", async () => {
      await saveCredentials(next.username, next.password);
      setPassword((current) => current === next.password ? "" : current);
      return "凭据已安全保存，后台正在尝试连接教务系统";
    });
  }

  useEffect(() => {
    const saved = savedSyncSettings.current;
    if (!edited.current.has("sync") || saved === null || (saved.syncTime === syncTime && saved.baseUrl === baseUrl)) return;
    const timeout = window.setTimeout(() => {
      const next = { syncTime, baseUrl };
      void action("sync", async () => {
        await saveSyncSettings(next.syncTime, next.baseUrl);
        savedSyncSettings.current = next;
        updateCache(next);
        return "同步设置已保存";
      }, false);
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [baseUrl, syncTime]);

  useEffect(() => {
    const next = localDomain.trim().toLowerCase();
    if (!edited.current.has("domain") || savedLocalDomain.current === null || next.length === 0 || savedLocalDomain.current === next) return;
    const timeout = window.setTimeout(() => {
      void action("localDomain", async () => {
        await saveLocalDomain(next);
        savedLocalDomain.current = next;
        updateCache({ localDomain: next });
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
        updateCache({ localDomain: domain });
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

  const hasPassword = state.status === "success" && state.data.hasPassword;
  if (state.status === "error") return <ErrorState>
    {state.error.message}<Button onClick={reload}>重试</Button>
    <SoftwareUpdates />
  </ErrorState>;

  return <div className="settings-stack" inert={state.status === "loading"} aria-busy={state.status === "loading"}>
    <SettingsSection title="教务凭据" icon={KeyRound} detail={<>
      <span>{hasPassword ? "密码已配置" : "尚未配置密码"}</span>
      <span>与 MY 邮箱、校园网共用</span>
    </>}>
      <AccountForm name="教务账号" username={username} onUsername={value => { edited.current.add("username"); setUsername(value); }} password={password}
        onPassword={setPassword} saved={hasPassword} busy={busy === "credentials"}
        disabled={busy !== null} onSubmit={submitCredentials} />
    </SettingsSection>
    <LearningAccountSettings />
    <SettingsSection title="自动同步" icon={Clock3}>
      <div className="settings-form">
        <ControlLabel><span>每日同步时间</span><TimeField value={syncTime} onChange={value => { edited.current.add("sync"); setSyncTime(value); }} /></ControlLabel>
        <ControlLabel><span>教务系统地址</span>
          <Input type="url" value={baseUrl} onChange={event => { edited.current.add("sync"); setBaseUrl(event.target.value); }} required />
        </ControlLabel>
        <Button variant="primary" disabled={busy !== null || !hasPassword} onClick={synchronizeNow}>
          <RefreshCw size={15} className={busy === "connect" ? "spin" : ""} />
          {busy === "connect" ? "正在联网" : "立即联网同步"}
        </Button>
      </div>
      <Switch label="只看计入最终加权" checked={weightedOnly} disabled={busy !== null} onChange={changeWeightedOnly} />
    </SettingsSection>
    <ReminderSettings />
    <HomeLayoutSettings />
    <SettingsSection title="本地访问" icon={Globe2}
      detail={<span>{localDomain.trim() && `重启后访问 http://${localDomain.trim().toLowerCase()}`}</span>}>
      <div className="settings-form">
        <ControlLabel className="wide-field"><span>本地域名</span>
          <Input aria-label="本地域名" type="text" value={localDomain} disabled={busy === "localDomain"}
            onChange={event => { edited.current.add("domain"); setLocalDomain(event.target.value); }} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </ControlLabel>
        <Button disabled={busy !== null || !localDomain.trim()} onClick={() => void restartLocalService()}>
          <RotateCw className={busy === "restart" ? "spin" : undefined} size={15} />重启服务
        </Button>
      </div>
    </SettingsSection>
    <SoftwareUpdates />
  </div>;
}
