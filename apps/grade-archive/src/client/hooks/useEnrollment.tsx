import { onRefresh } from "../startup";
import { useSlowRead } from "./usePageLoading";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { EnrollmentEvent, Enrollment, EnrollmentAction, EnrollmentProgress } from "../../domain/enrollment";
import { ApiError, getEnrollment, queryEnrollment } from "../api";
import { useToast } from "../components/ui";
const EnrollmentProgressNotice = lazy(() => import("../components/EnrollmentProgressNotice"));

const feedback = (e: unknown) => e instanceof ApiError && e.code !== "INVALID_RESPONSE"
  ? e.message : "连接本机选课服务失败，请刷新后重试。";

function useSession() {
  const { pathname } = useLocation();
  const { notify, dismissOperation } = useToast();
  const [data, setData] = useState<Enrollment | null>(null);
  const [pageMounted, setPageMounted] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<EnrollmentAction["action"] | null>(null);
  const [loading, setLoading] = useState<Enrollment["loading"]>();
  const pending = useRef(false);
  const version = useRef(0);
  const reading = useRef<number | null>(null);
  const accept = useCallback((next: Enrollment) => {
    setError("");
    setData(next);
    if (!next.reading) setLoading(undefined);
  }, []);
  const refresh = useCallback(async () => {
    if (pending.current || reading.current === version.current) return;
    const id = version.current;
    reading.current = id;
    try {
      const next = await getEnrollment();
      if (id === version.current) accept(next);
    } catch (e) {
      if (id !== version.current) return;
      if (e instanceof ApiError && e.code === "MISSING_CREDENTIALS") {
        setData(null);
      }
      setError(feedback(e));
    } finally {
      if (reading.current === id) reading.current = null;
    }
  }, [accept]);

  // Keep the outgoing timetable visible until the page transition ends.
  useEffect(() => {
    if (!pageMounted && pathname !== "/enrollment" && !busy && !data?.reading) setData(null);
  }, [pageMounted, pathname, busy, data]);

  useEffect(() => {
    const current = pathname === "/enrollment";
    if (current) void refresh();
    const focus = () => { if (current) void refresh(); };
    const reset = () => {
      ++version.current;
      setData(null);
      setLoading(undefined);
      setError("");
      if (current) void refresh();
    };
    const storage = (e: StorageEvent) => {
      if (e.key?.endsWith("academic:generation")) reset();
    };
    const unsubscribe = onRefresh("Enrolled", focus, true);
    window.addEventListener("focus", focus);
    window.addEventListener("storage", storage);
    window.addEventListener("bjut:account-changed", reset);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", focus);
      window.removeEventListener("storage", storage);
      window.removeEventListener("bjut:account-changed", reset);
    };
  }, [pathname, refresh]);

  const fetching = busy === "search" || busy === "more" || busy === "timetable";
  const recovering = !!data?.reading;
  const receive = useCallback((event: EnrollmentEvent) => {
    if (event.kind === "loading") {
      setLoading(event);
    } else if (!pending.current) {
      if (event.kind === "idle") void refresh();
    }
  }, [refresh]);

  // After reconnecting, follow only the in-flight local read. Never reissue a school query.
  useEffect(() => {
    if (!recovering || busy || error) return;
    const timeout = setTimeout(() => void refresh(), 1100);
    return () => clearTimeout(timeout);
  }, [data, recovering, busy, error, refresh]);

  const run = useCallback(async (command: EnrollmentAction) => {
    if (pending.current) return false;
    const id = ++version.current;
    pending.current = true;
    dismissOperation("enrollment");
    setLoading(undefined);
    setBusy(command.action);
    let recover = false;
    try {
      const next = await queryEnrollment(command);
      if (id !== version.current) return false;
      accept(next);
      notify({ operation: "enrollment", kind: next.notice ? "info" : "success",
        message: next.notice || (command.action === "timetable" ? "课表已更新" : "已更新教学班") });
      return !next.notice;
    } catch (e) {
      if (id !== version.current) return false;
      notify({ operation: "enrollment", kind: "error", message: feedback(e) });
      recover = true;
      return false;
    } finally {
      pending.current = false;
      setBusy(null);
      if (recover || id !== version.current) void refresh();
    }
  }, [accept, notify, refresh, dismissOperation]);
  const load = fetching || recovering ? loading ?? data?.loading : undefined;
  const opening = useSlowRead(pathname === "/enrollment" && !data && !error);
  const message = opening ? "读取选课信息" : busy === "more" ? "追加教学班" : busy === "timetable" ? "刷新课表"
    : recovering ? "读取教务数据" : "查询教学班";
  const progress: EnrollmentProgress | null = opening || fetching || recovering
    ? { message: load?.message || message, completed: load?.completed ?? 0, total: load?.total ?? 0 }
    : null;
  const source = fetching ? "loading" : recovering ? "reconnect" : "";
  return { data, error, busy: busy ?? (recovering ? "read" as const : null), run, refresh, progress, source, receive, setPageMounted };
}

const Context = createContext<ReturnType<typeof useSession> | null>(null);

export function EnrollmentProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const { progress, source, receive } = session;
  return <Context.Provider value={session}>
    {children}
    {progress && <Suspense fallback={null}>
      <EnrollmentProgressNotice loading={progress} source={source} receive={receive} />
    </Suspense>}
  </Context.Provider>;
}

export function useEnrollment() {
  const value = useContext(Context);
  if (!value) throw new Error("EnrollmentProvider missing");
  return value;
}
