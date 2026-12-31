import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  getSettings, restartService, saveLocalDomain, saveSyncSettings, saveWeightedOnly, snapshots, syncEverything,
} from "../api";
import { useToast } from "../components/ui";
import { onCampusLoginChange } from "../page-cache";
import { useApiQuery } from "./useApiQuery";

type Operation = "connect" | "weightedOnly" | "sync" | "localDomain" | "restart";

export function useSettingsEditor() {
  const { state, reload } = useApiQuery(getSettings, snapshots.settings, "设置", null);
  const { begin } = useToast();
  useEffect(() => onCampusLoginChange((_, external) => {
    if (external) reload();
  }), [reload]);
  const initial = state.status === "success" ? state.data : null;
  const [syncTime, setSyncTime] = useState(initial?.syncTime ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [weightedOnly, setWeightedOnly] = useState(initial?.weightedOnly ?? false);
  const [localDomain, setLocalDomain] = useState(initial?.localDomain ?? "");
  const [busy, setBusy] = useState<Partial<Record<Operation, boolean>>>({});
  function mark(name: Operation, pending: boolean) {
    setBusy(current => ({ ...current, [name]: pending }));
  }
  const edited = useRef(new Set<"sync" | "weightedOnly" | "domain">());
  const savedSyncSettings = useRef<{ syncTime: string; baseUrl: string } | null>(null);
  const savedLocalDomain = useRef<string | null>(null);

  // An incoming refresh may update untouched fields, never an edit in progress.
  useLayoutEffect(() => {
    if (state.status !== "success") return;
    const data = state.data;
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

  async function action(name: Operation, operation: () => Promise<string>) {
    mark(name, true);
    const finish = begin("settings-" + name, name === "connect" ? "正在准备同步" : "正在保存设置");
    try {
      const message = await operation();
      finish(message);
    }
    catch (caught) { finish({ kind: "error", message: caught instanceof Error ? caught.message : String(caught) }); }
    finally { mark(name, false); }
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
    });
  }

  function synchronizeNow() {
    void action("connect", async () => {
      await syncEverything();
      return "";
    });
  }

  // Serialize saves for this form only. If the user edits while a write is
  // running, save the most recent values after it settles, including undo.
  const attempted = useRef<{ syncTime: string; baseUrl: string } | null>(null);
  useEffect(() => {
    if (busy.sync || !edited.current.has("sync") || !savedSyncSettings.current) return;
    const previous = attempted.current ?? savedSyncSettings.current;
    if (previous.syncTime === syncTime && previous.baseUrl === baseUrl) return;
    const timeout = window.setTimeout(() => {
      const next = attempted.current = { syncTime, baseUrl };
      void action("sync", async () => {
        await saveSyncSettings(next.syncTime, next.baseUrl);
        savedSyncSettings.current = next;
        updateCache(next);
        return "同步设置已保存";
      });
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [baseUrl, syncTime, busy.sync]);

  useEffect(() => {
    const next = localDomain.trim().toLowerCase();
    if (busy.restart || !edited.current.has("domain") || savedLocalDomain.current === null || next.length === 0 || savedLocalDomain.current === next) return;
    const timeout = window.setTimeout(() => {
      void action("localDomain", async () => {
        await saveLocalDomain(next);
        savedLocalDomain.current = next;
        updateCache({ localDomain: next });
        setLocalDomain((current) => current.trim().toLowerCase() === next ? next : current);
        return "本地域名已保存，重启服务后生效";
      });
    }, 600);
    return () => window.clearTimeout(timeout);
  }, [localDomain, busy.restart]);

  async function restartLocalService() {
    mark("restart", true);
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
      mark("restart", false);
    }
  }

  return {
    state, reload, initial, busy, syncTime, baseUrl, weightedOnly, localDomain,
    changeWeightedOnly, synchronizeNow, restartLocalService,
    changeTime(value: string) { edited.current.add("sync"); attempted.current = null; setSyncTime(value); },
    changeUrl(value: string) { edited.current.add("sync"); attempted.current = null; setBaseUrl(value); },
    changeDomain(value: string) { edited.current.add("domain"); setLocalDomain(value); },
  };
}
