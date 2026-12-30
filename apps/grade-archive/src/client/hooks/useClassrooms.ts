import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { campusRequest } from "../api";
import { catalog, rooms, schedule } from "../classrooms";
import { useToast } from "../components/ui";
import { academicGeneration, pageCache } from "../page-cache";
import { onRefresh } from "../startup";

type Snapshot<T> = { key: string; at: number; data: T };
export const roomFreshMs = 5 * 60_000;

// Bound the number of snapshots, especially for searches covering the entire campus.
function resource<T>(
  name: string, path: string, schema: z.ZodType<T>, limit: number, label: string,
  success: (data: T) => string, matches?: (data: T, params: { date?: string; room?: { id: string } }) => boolean,
) {
  const cache = pageCache("rooms-" + name, z.array(z.object({ key: z.string(), at: z.number(), data: schema })));
  const pending = new Map<string, Promise<Snapshot<T>>>();
  return {
    name, label, success,
    read: (key: string): Snapshot<T> | undefined => cache.read()?.find(entry => entry.key === key),
    load(key: string, refresh = false) {
      const owner = academicGeneration();
      const id = JSON.stringify([owner, key]);
      const inflight = pending.get(id);
      if (inflight) return inflight;
      // Finish a read after navigation without letting it update a different view or account.
      const params = JSON.parse(key);
      if (refresh && path === "schedule" && params.room) params.refresh = true;
      const request = campusRequest("/api/classrooms/" + path, params, schema).then(data => {
        if (matches && !matches(data, params)) throw new Error("教室或日期与查询不符");
        const entry = { key, at: Date.now(), data };
        if (owner === academicGeneration()) {
          const rest = cache.read()?.filter(v => v.key !== key) ?? [];
          cache.write([entry, ...rest].slice(0, limit));
        }
        return entry;
      }).finally(() => pending.delete(id));
      pending.set(id, request);
      return request;
    },
  };
}
export const optionsData = resource("options", "options", catalog, 1, "教室信息", () => "教室信息已更新");
export const freeData = resource("free-v2", "search", rooms, 4, "空教室", data => "查到 " + data.rooms.length + " 间空教室");
export const directoryData = resource("directory-v2", "schedule", rooms, 2, "教室列表", () => "教室列表已更新");
export const weekData = resource("week", "schedule", schedule, 48, "教室占用", () => "占用表已更新",
  (data, params) => data.id === params.room?.id && data.date === params.date);

export function useClassrooms<T>(source: ReturnType<typeof resource<T>>, params: object | null) {
  const key = params && JSON.stringify(params);
  const { begin } = useToast();
  const [result, setResult] = useState(() => ({
    key, snapshot: key ? source.read(key) : undefined, busy: !!key, failed: false,
  }));
  const [version, update] = useState(0);
  const intent = useRef<"manual" | "sync" | null>(null);
  const reload = useCallback(() => {
    intent.current = "manual";
    update(v => v + 1);
  }, []);
  useEffect(() => !key ? undefined : onRefresh("Rooms", () => {
    intent.current = "sync";
    update(v => v + 1);
  }, true), [key]);

  useEffect(() => {
    if (!key) return;
    let live = true;
    let finish: ReturnType<typeof begin> | undefined;
    const snapshot = source.read(key);
    const age = Date.now() - (snapshot?.at ?? 0);
    const fresh = !!snapshot && age >= 0 && age < roomFreshMs;
    const busy = !!intent.current || !fresh;
    setResult({ key, snapshot, busy, failed: false });
    if (!busy) return;
    queueMicrotask(async () => {
      if (!live) return;
      const manual = intent.current === "manual";
      const force = intent.current !== null;
      intent.current = null;
      finish = begin("rooms-" + source.name, "正在查询" + source.label, manual);
      try {
        const next = await source.load(key, force);
        if (!live) return;
        setResult({ key, snapshot: next, busy: false, failed: false });
        finish(manual ? source.success(next.data) : undefined);
      } catch (error) {
        if (!live) return;
        setResult({ key, snapshot, busy: false, failed: true });
        const message = error instanceof Error ? error.message : source.label + "查询失败";
        finish({ kind: "error", message });
      }
    });
    return () => { live = false; finish?.(); };
  }, [key, version, source, begin]);
  const current = result.key === key && !!key;
  const saved = current ? result.snapshot : key ? source.read(key) : undefined;
  return { data: saved?.data, at: saved?.at, failed: current && result.failed, busy: !!key && (!current || result.busy), reload };
}
