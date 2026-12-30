import { useToast } from "../components/ui";
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { CHANGES_READY } from '../api';
import { learningCall, learningSettings } from '../learning-api';
import { LEARNING_REFRESH_EVENT, isLearningJobActive, learningJobTitle, loadingLibrary, type LearningStatus } from '../learning-status';
import { pageCache } from '../page-cache';
import { layoutSchema, learningScopes } from '../../domain/learning-materials';

const libraryCache = pageCache('library', z.object({
  canSaveReading: z.boolean().optional(), libraryId: z.string(), loggedIn: z.boolean(), selectedCourseIds: z.array(z.string()),
  courses: z.array(z.object({ id: z.string(), name: z.string() })),
  preferences: z.object({ concurrency: z.union([z.literal('auto'), z.number().int().positive()]), scope: z.enum(learningScopes), layout: layoutSchema.optional() }).optional(),
  checks: z.record(z.string(), z.object({
    missing: z.number(), readings: z.number().optional(), downloaded: z.number(), unavailable: z.number(),
    failed: z.boolean(), revision: z.string().optional(),
  })).optional(),
}), 'learning');

function initialLibrary(): LearningStatus | null {
  // Strip the previously cached phone number, including for returning users
  // who never reopen Settings.
  const settings = learningSettings.read();
  if (settings) learningSettings.write(settings);
  const last = libraryCache.read();
  if (!last) return null;
  return {
    ...loadingLibrary, canSaveReading: !!last.canSaveReading,
    loggedIn: last.loggedIn, libraryId: last.libraryId, courses: last.courses, selectedCourseIds: last.selectedCourseIds,
    ...(last.preferences && { preferences: last.preferences }),
    ...(last.checks && { checks: Object.fromEntries(Object.entries(last.checks).map(([id, check]) =>
      [id, { ...check, readings: check.readings ?? 0, revision: check.revision ?? '' }])) }),
  };
}

// One poll feeds both the task controls and the course list, even while switching pages.
function useLearningSession() {
  const { notify, begin } = useToast();
  const [status, setStatus] = useState<LearningStatus | null>(initialLibrary);
  const [pending, setPending] = useState(false);
  const [pollError, setPollError] = useState('');
  const requestVersion = useRef(0);
  const mutating = useRef(false);
  const running = useRef(false);
  const lastPoll = useRef({ value: '', at: 0 });
  const lastWarning = useRef('');
  const accept = useCallback((next: LearningStatus) => {
    if (next.vaultWarning && next.vaultWarning !== lastWarning.current) {
      notify({ kind: 'error', message: next.vaultWarning, action: { label: '设置', href: '/settings#learning-account' } });
    }
    lastWarning.current = next.vaultWarning ?? '';
    const job = next.job;
    if (!job) return;
    if (isLearningJobActive(job)) running.current = true;
    else {
      if (running.current && job.state !== 'idle') {
        window.dispatchEvent(new Event(CHANGES_READY));
        const failed = job.state === 'failed' || job.state === 'partial';
        const detail = failed ? job.errors?.[0] : job.state === 'completed' && job.mode === 'download'
          ? `新增 ${job.downloaded} 个文件` : '';
        notify({ operation: 'learning-task', kind: failed ? 'error' : job.state === 'cancelled' ? 'info' : 'success',
          message: [learningJobTitle(job), detail].filter(Boolean).join(' · ') });
      }
      running.current = false;
    }
    const reconnecting = !next.loggedIn && !next.libraryId && (next.busy || !!next.loginError);
    setPollError(reconnecting ? next.loginError ?? '' : '');
    // A quiet poll should neither rewrite storage nor redraw the course tree.
    const value = JSON.stringify(next);
    const now = Date.now();
    if (value === lastPoll.current.value && now - lastPoll.current.at < 300_000) return;
    lastPoll.current = { value, at: now };
    if (reconnecting) {
      setStatus(previous => previous?.loggedIn ? { ...previous, job, busy: true, loginError: next.loginError ?? '', vaultWarning: next.vaultWarning ?? '' } : next);
      return;
    }
    if (!next.loggedIn && !next.busy) libraryCache.remove();
    else libraryCache.write(next);
    setStatus(next);
  }, [notify]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    const update = async () => {
      if (fetching || mutating.current) return;
      fetching = true;
      clearTimeout(timer);
      const version = ++requestVersion.current;
      try {
        const next = await learningCall('');
        if (alive && version === requestVersion.current) accept(next);
      } catch (e) {
        if (alive && version === requestVersion.current) setPollError(e instanceof Error ? e.message : '状态获取失败');
      } finally {
        fetching = false;
        if (alive) timer = setTimeout(update, running.current ? 1000 : 1500);
      }
    };
    const onRefresh = () => { ++requestVersion.current; void update(); };
    window.addEventListener(LEARNING_REFRESH_EVENT, onRefresh);
    void update();
    return () => {
      alive = false;
      ++requestVersion.current;
      clearTimeout(timer);
      window.removeEventListener(LEARNING_REFRESH_EVENT, onRefresh);
    };
  }, [accept]);

  const disabled = pending || !!status?.busy || isLearningJobActive(status?.job) || !status?.loggedIn;
  async function send(path: string, values: object) {
    if (mutating.current) return false;
    mutating.current = true;
    const version = ++requestVersion.current;
    setPending(true);
    const organizing = path === "/layout" && "organize" in values && values.organize === true;
    const finish = begin("learning-action", path === "/download" ? "正在准备学习资料"
      : path === "/reading/save" ? "正在保存章节正文"
      : path === "/layout" ? organizing ? "正在整理已有下载" : "正在保存目录" : "正在更新学习通");
    try {
      const result = await learningCall(path, values);
      if (path === '/download') running.current = true;
      const next = await learningCall('');
      if (version === requestVersion.current) accept(next);
      if (path === "/reading/save") {
        finish(result.saved ? "正文已保存到章节目录" : "正文已保存在本机");
      } else if (path === "/layout") {
        if (!organizing) finish("目录设置已保存");
        else if (result.skipped) finish({ kind: "info", message: `已整理 ${result.moved} 个文件，${result.skipped} 个未移动` });
        else finish(`目录已保存，已整理 ${result.moved} 个文件`);
      } else finish(path === "/download" ? undefined : "学习通已更新");
      return true;
    } catch (e) {
      finish({ kind: 'error', message: e instanceof Error ? e.message : '操作失败，请重试' });
      return false;
    } finally {
      mutating.current = false;
      setPending(false);
      window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT));
    }
  }

  async function submit(path: string, values: object) {
    if (!status || disabled) return false;
    return send(path, { ...values, libraryId: status.libraryId });
  }
  const control = (action: 'pause' | 'resume' | 'cancel' | 'restore') => send('/' + action, {});
  return { status, disabled, pending, submit, control, pollError };
}

const LearningContext = createContext<ReturnType<typeof useLearningSession> | null>(null);
export function LearningProvider({ children }: { children: ReactNode }) {
  return createElement(LearningContext.Provider, { value: useLearningSession() }, children);
}
export function useOptionalLearningStatus() {
  return useContext(LearningContext);
}
export function useLearningStatus() {
  const context = useOptionalLearningStatus();
  if (!context) throw new Error('缺少 LearningProvider');
  return context;
}
