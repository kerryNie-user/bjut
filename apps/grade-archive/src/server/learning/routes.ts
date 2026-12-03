import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LearningNetworkError } from './transport.js';
import { assignCourseTerms, type TermReference } from './terms.js';
import { userDataDirectory } from '../platform/paths.js';
import { LearningCredentialFile, type LearningCredentials } from './credentials.js';
import { LearningSession } from './session.js';
import { LearningScanner } from './scanner.js';
import { DownloadStore, type DownloadItem } from './downloads.js';
import { LearningJobControl, type ActiveJobState } from './job-control.js';
import type { LearningCourse } from './parser.js';

type JobState = 'idle' | ActiveJobState | 'completed' | 'partial' | 'cancelled' | 'failed';
interface LearningJob {
  state: JobState;
  phase: 'idle' | 'connecting' | 'scanning' | 'checked' | 'downloading';
  mode: 'check' | 'download';
  concurrency: number;
  activeCourses: string[];
  scannedCourses: number;
  totalCourses: number;
  total: number;
  processed: number;
  downloaded: number;
  skipped: number;
  unavailable: number;
  course: string;
  file: string;
  errors: string[];
}
interface CourseCheck { missing: number; downloaded: number; unavailable: number; failed: boolean; checking?: boolean }
const initialJob = (): LearningJob => ({
  state: 'idle', phase: 'idle', mode: 'download', concurrency: 3, activeCourses: [],
  scannedCourses: 0, totalCourses: 0, total: 0, processed: 0, downloaded: 0,
  skipped: 0, unavailable: 0, course: '', file: '', errors: [],
});
const activeStates = new Set<JobState>(['running', 'pausing', 'paused', 'cancelling']);

export function registerLearningRoutes(app: FastifyInstance, references: () => { timetable: TermReference[]; grades: TermReference[] } = () => ({ timetable: [], grades: [] })) {
  let checks: Record<string, CourseCheck> = {};
  let session: LearningSession | null = null;
  let account = '';
  let courses: LearningCourse[] = [];
  let busy = false;
  let control: LearningJobControl | null = null;
  let task: Promise<void> | null = null;
  let job = initialJob();
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryAttempt = 0;
  let closed = false;
  const credentialFile = new LearningCredentialFile();
  let saved = false;
  let loginError = '';
  const occupied = () => activeStates.has(job.state);

  const connect = async (value: LearningCredentials, persist = false, currentControl?: LearningJobControl) => {
    const next = new LearningSession();
    await next.login(value.phone, value.password, currentControl);
    await currentControl?.checkpoint();
    if (persist) { await credentialFile.save(value); saved = true; }
    const list = await new LearningScanner(next, currentControl).courses();
    await currentControl?.checkpoint();
    session = next; account = value.phone; courses = list; loginError = '';
    recoveryAttempt = 0; clearTimeout(recoveryTimer);
  };
  const restore = async () => {
    if (busy || closed || occupied()) return;
    clearTimeout(recoveryTimer); busy = true;
    try {
      const value = await credentialFile.read();
      saved = value !== null;
      if (value) await connect(value);
    } catch (error) {
      loginError = error instanceof Error ? error.message : '自动登录失败';
      if (error instanceof LearningNetworkError && error.retryable && !closed) {
        const ms = Math.min(30000 * 2 ** recoveryAttempt++, 300000);
        recoveryTimer = setTimeout(() => { void restore(); }, ms);
        recoveryTimer.unref();
      }
    } finally { busy = false; }
  };
  const configPath = join(userDataDirectory('GradeArchive'), 'learning', 'downloads.json');
  let root = join(homedir(), 'Desktop', 'BJUT');
  app.addHook('onReady', async () => {
    try {
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      if (typeof config.root === 'string' && isAbsolute(config.root)) root = config.root;
    } catch { /* Use the default download directory. */ }
    void restore();
  });
  app.post('/api/learning/settings', async (req, reply) => {
    const parsed = z.object({ root: z.string().trim().min(1) }).safeParse(req.body);
    if (!parsed.success || !isAbsolute(parsed.data.root)) return reply.code(400).send({ message: '请输入完整的绝对路径' });
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前任务结束后再修改目录' });
    busy = true;
    try {
      await mkdir(join(userDataDirectory('GradeArchive'), 'learning'), { recursive: true });
      await writeFile(configPath + '.tmp', JSON.stringify(parsed.data), { mode: 0o600 });
      await rename(configPath + '.tmp', configPath);
      root = parsed.data.root; checks = {};
      return { ok: true };
    } finally { busy = false; }
  });
  app.get('/api/learning', async () => ({
    loggedIn: session !== null, busy, saved, phone: account, loginError,
    courses: assignCourseTerms(courses.map(({ id, name }) => ({ id, name: name.replace(/\s*置顶\s*$/, '').trim() })), references().timetable, references().grades),
    root, job, checks,
  }));
  app.post('/api/learning/login', async (req, reply) => {
    const parsed = z.object({ phone: z.string().regex(/^1\d{10}$/), password: z.string().min(1).max(256) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请输入正确的手机号和密码' });
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前操作完成' });
    busy = true;
    try { await connect(parsed.data, true); return { ok: true }; }
    catch (error) { return reply.code(400).send({ message: error instanceof Error ? error.message : '学习通登录失败' }); }
    finally { busy = false; }
  });
  app.post('/api/learning/restore', async (_req, reply) => {
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前操作完成' });
    await restore();
    if (loginError) return reply.code(400).send({ message: loginError });
    return { ok: true };
  });
  app.post('/api/learning/download', async (req, reply) => {
    const parsed = z.object({
      checkOnly: z.boolean().optional(),
      concurrency: z.number().int().min(1).max(6).default(3),
      courseIds: z.array(z.string()).min(1).max(1000),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请选择课程，并将并发数设为 1–6 的整数' });
    if (busy || occupied()) return reply.code(409).send({ message: '已有操作正在进行，请先继续或取消当前任务' });
    const ids = new Set(parsed.data.courseIds);
    const selected = courses.filter((course) => ids.has(course.id));
    if (selected.length !== ids.size) return reply.code(400).send({ message: '课程列表已变化，请重新登录' });
    const currentJob: LearningJob = {
      ...initialJob(), state: 'running', phase: 'connecting', totalCourses: selected.length,
      mode: parsed.data.checkOnly ? 'check' : 'download', concurrency: parsed.data.concurrency,
    };
    job = currentJob;
    const currentControl = new LearningJobControl((state) => { currentJob.state = state; });
    control = currentControl;
    const signal = currentControl.signal;
    const activeCourses = new Map<string, string>();
    const updateActive = () => { currentJob.activeCourses = [...activeCourses.values()]; };
    const run = async () => {
      try {
        await currentControl.checkpoint();
        const value = await credentialFile.read();
        await currentControl.checkpoint();
        if (value) await connect(value, false, currentControl);
        if (!session) throw new Error('请先在设置中保存学习通账号');
        await currentControl.checkpoint();
        const active = session;
        // Re-resolve URLs after reauthentication; never silently scan another course.
        const refreshed = selected.map((course) => {
          const next = courses.find((candidate) => candidate.id === course.id);
          if (!next) throw new Error(`课程列表已变化：${course.name}，请重新选择课程`);
          return next;
        });
        const scanner = new LearningScanner(active, currentControl);
        const store = new DownloadStore(root, account, join(userDataDirectory('GradeArchive'), 'learning', 'receipts'));
        const items = new Map<string, DownloadItem>();
        currentJob.phase = 'scanning';
        let nextIndex = 0;
        const scanCourse = async (course: LearningCourse) => {
          activeCourses.set(course.id, course.name); updateActive(); currentJob.course = course.name;
          const checked: CourseCheck = { missing: 0, downloaded: 0, unavailable: 0, failed: false, checking: true };
          const seen = new Set<string>();
          if (parsed.data.checkOnly) checks[course.id] = checked;
          else delete checks[course.id];
          try {
            for await (const page of scanner.materials(course, signal)) {
              await currentControl.checkpoint();
              currentJob.unavailable += page.unavailable.length;
              checked.unavailable += page.unavailable.length;
              for (const item of page.items) {
                const key = `${item.courseId}:${item.id}:${item.version}`;
                items.set(key, item); currentJob.total = items.size;
                if (parsed.data.checkOnly && !seen.has(key)) {
                  seen.add(key);
                  if (await currentControl.run(() => store.isDownloaded(item))) checked.downloaded++;
                  else checked.missing++;
                }
              }
            }
            await currentControl.checkpoint();
            currentJob.scannedCourses++;
          } catch (error) {
            checked.failed = true;
            if (signal.aborted) throw error;
            currentJob.errors.push(`${course.name}：${error instanceof Error ? error.message : '扫描失败'}`);
            currentJob.scannedCourses++;
          } finally {
            checked.checking = false;
            activeCourses.delete(course.id); updateActive();
          }
        };
        const worker = async () => {
          while (true) {
            await currentControl.checkpoint();
            const course = refreshed[nextIndex++];
            if (!course) return;
            await scanCourse(course);
          }
        };
        // All workers must settle before the task can be replaced or cancelled.
        const results = await Promise.allSettled(Array.from({ length: Math.min(currentJob.concurrency, refreshed.length) }, worker));
        signal.throwIfAborted();
        const failedWorker = results.find((result) => result.status === 'rejected');
        if (failedWorker?.status === 'rejected') throw failedWorker.reason;
        await currentControl.checkpoint();
        if (parsed.data.checkOnly) {
          currentJob.phase = 'checked';
          currentJob.state = currentJob.errors.length ? 'partial' : 'completed';
          return;
        }
        currentJob.phase = 'downloading';
        // Downloads stay serial: files with identical names share a destination directory.
        for (const item of items.values()) {
          await currentControl.checkpoint();
          currentJob.course = item.courseName; currentJob.file = item.name;
          currentJob.activeCourses = [item.courseName];
          try {
            const result = await currentControl.run(() => store.download(item, (url) => active.request(url, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
            }, true), signal));
            currentJob[result.status === 'skipped' ? 'skipped' : 'downloaded']++;
          } catch (error) {
            if (signal.aborted) throw error;
            currentJob.errors.push(`${item.courseName} / ${item.name}：${error instanceof Error ? error.message : '下载失败'}`);
          }
          currentJob.processed++;
        }
        await currentControl.checkpoint();
        currentJob.state = currentJob.errors.length ? 'partial' : 'completed';
      } catch (error) {
        currentJob.state = signal.aborted ? 'cancelled' : 'failed';
        if (!signal.aborted) currentJob.errors.push(error instanceof Error ? error.message : '任务失败');
      } finally {
        currentJob.file = ''; currentJob.activeCourses = [];
        control = null;
      }
    };
    task = run().finally(() => { task = null; });
    return reply.code(202).send({ ok: true });
  });
  app.post('/api/learning/pause', async (_req, reply) => {
    if (!control || !['running', 'pausing', 'paused'].includes(job.state)) return reply.code(409).send({ message: '当前没有可暂停的任务' });
    control.pause(); return { ok: true };
  });
  app.post('/api/learning/resume', async (_req, reply) => {
    if (!control || !['paused', 'pausing'].includes(job.state)) return reply.code(409).send({ message: '当前没有已暂停的任务' });
    control.resume(); return { ok: true };
  });
  app.post('/api/learning/cancel', async () => { control?.cancel(); return { ok: true }; });
  app.addHook('onClose', async () => {
    closed = true; clearTimeout(recoveryTimer); control?.cancel(); await task;
  });
}
