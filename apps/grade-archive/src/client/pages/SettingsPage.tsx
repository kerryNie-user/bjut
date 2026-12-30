import { onCampusLoginChange } from "../page-cache";
import { WebVpn } from "../components/WebVpn";
import { Anchor, Button, Disclosure, DisclosureTitle, ControlLabel, ErrorState, Input, SettingsSection, Switch, TimeField, useToast } from "../components/ui";
import { useCampusLink } from "../hooks/useCampusLink";
import { ReminderSettings } from "../components/ReminderSettings";
import { HomeLayoutSettings } from "../components/HomeLayoutSettings";
import { GithubFeedback } from "../components/GithubFeedback";
import { SoftwareUpdates } from "../components/SoftwareUpdates";
import { CampusAccountSettings } from "../components/CampusAccountSettings";
import { AccountForm } from "../components/AccountForm";
import { LearningAccountSettings } from '../components/LearningAccountSettings';
import { ArrowUpRight, Globe2, KeyRound, RefreshCw, RotateCw, Clock3 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { getSettings, snapshots, restartService, saveCredentials, saveLocalDomain, saveSyncSettings, saveWeightedOnly, syncEverything } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";
import "../settings.css";

export function SettingsPage() {
  const campusLink = useCampusLink();
  const { state, reload } = useApiQuery(getSettings, snapshots.settings, "设置", null);
  const { begin } = useToast();
  useEffect(() => onCampusLoginChange((_, external) => {
    if (external) reload();
  }), [reload]);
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
    const finish = begin("settings-" + name, name === "connect" ? "正在准备同步" : "正在保存设置");
    try {
      const message = await operation();
      finish(message);
      if (refresh) reload();
    }
    catch (caught) { finish({ kind: "error", message: caught instanceof Error ? caught.message : String(caught) }); }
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
      await syncEverything();
      return "";
    }, false);
  }

  function submitCredentials() {
    const next = { username: username.trim(), password };
    if (busy !== null || !next.username || !next.password) return;
    void action("credentials", async () => {
      await saveCredentials(next.username, next.password);
      setPassword((current) => current === next.password ? "" : current);
      return "教务凭据已保存";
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
    const finish = begin("settings-restart", "正在重启本地服务");
    try {
      const domain = localDomain.trim().toLowerCase();
      if (savedLocalDomain.current !== domain) {
        await saveLocalDomain(domain);
        savedLocalDomain.current = domain;
        updateCache({ localDomain: domain });
        setLocalDomain(domain);
      }
      const result = await restartService();
      finish("正在打开新地址");
      window.setTimeout(() => window.location.replace(new URL("/settings", `${result.url}/`).href), 0);
    } catch (caught) {
      finish({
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
    </>}>
      <AccountForm name="教务账号" username={username} onUsername={value => { edited.current.add("username"); setUsername(value); }} password={password}
        onPassword={setPassword} saved={hasPassword} busy={busy === "credentials"}
        disabled={busy !== null} onSubmit={submitCredentials} />
    </SettingsSection>
    {(["my", "network"] as const).map(service =>
      <CampusAccountSettings key={service} service={service} settings={initial} reload={reload} />)}
    <LearningAccountSettings />
    <SettingsSection title="自动同步" icon={Clock3}>
      <div className="settings-form">
        <ControlLabel className="wide-field"><span>每日同步时间</span><TimeField value={syncTime} onChange={value => { edited.current.add("sync"); setSyncTime(value); }} /></ControlLabel>
        <Button variant="primary" disabled={busy !== null} onClick={synchronizeNow}>
          <RefreshCw size={15} className={busy === "connect" ? "spin" : ""} />
          {busy === "connect" ? "正在同步" : "立即同步全部"}
        </Button>
      </div>
      <Switch label="只看计入最终加权" checked={weightedOnly} disabled={busy !== null} onChange={changeWeightedOnly} />
    </SettingsSection>
    <ReminderSettings />
    <HomeLayoutSettings />
    <SettingsSection title="网站与本地访问" icon={Globe2}>
      <WebVpn />
      <Disclosure className="site-directory">
        <DisclosureTitle>常用网站</DisclosureTitle>
        <div>
          {[
            ["教务管理", baseUrl.startsWith("https://") ? baseUrl : "https://jwglxt.bjut.edu.cn/"],
            ["查询空闲教室", "https://jwglxt.bjut.edu.cn/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155"],
            ["校园门户", "https://my.bjut.edu.cn/"], ["校园邮箱", "https://mail.bjut.edu.cn/"],
            ["网络自助", "https://jfself.bjut.edu.cn/"], ["WebVPN", "https://webvpn.bjut.edu.cn/"],
            ["学习通", "https://i.chaoxing.com/"], ["GitHub", "https://github.com/kerryNie-user/bjut"],
          ].map(([name, url]) => <Anchor key={name} target="_blank" href={campusLink(url!)}>{name}<ArrowUpRight size={14} /></Anchor>)}
        </div>
        <div className="settings-form">
          <ControlLabel className="wide-field"><span>教务系统地址</span>
            <Input type="url" value={campusLink(baseUrl)} readOnly={campusLink(baseUrl) !== baseUrl}
              onChange={event => { edited.current.add("sync"); setBaseUrl(event.target.value); }} required />
          </ControlLabel>
        </div>
      </Disclosure>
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
    <GithubFeedback key={state.status === "success" ? state.data.username : ""} />
  </div>;
}
