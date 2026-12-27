import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, isAbsolute, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { directoryId, directoryIds, kindLabels, learningScopes, scopeKinds, type LearningKind } from '../../../src/domain/learning-materials.js';
import { LearningNetworkError } from './transport.js';
import { assignCourseTerms, type TermReference } from './terms.js';
import { userDataDirectory } from '../platform/paths.js';
import { LearningCredentialFile, type LearningCredentials } from './credentials.js';
import { LearningSession } from './session.js';
import { LearningScanner } from './scanner.js';
import { DownloadStore, type DownloadItem } from './downloads.js';
import { LearningJobControl, type ActiveJobState } from './job-control.js';
import { CourseDirectory, LearningLibrary, materialKey, type CourseCheck } from './library.js';
import { chooseLearningFile, revealLearningFile } from './file-picker.js';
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
const initialJob = (): LearningJob => ({
  state: 'idle', phase: 'idle', mode: 'download', concurrency: 3, activeCourses: [],
  scannedCourses: 0, totalCourses: 0, total: 0, processed: 0, downloaded: 0,
  skipped: 0, unavailable: 0, course: '', file: '', errors: [],
});
const fileKey = z.string().regex(/^[a-f0-9]{64}$/);
const scopeSchema = z.enum(learningScopes).refine(scope => scope !== 'none').default('materials');
const activeStates = new Set<JobState>(['running', 'pausing', 'paused', 'cancelling']);

function failureMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  if ('code' in error && ('path' in error || 'dest' in error)) {
    return error.code === 'ENOSPC' ? '磁盘空间不足' : '无法读写本机文件，请检查下载目录和文件权限';
  }
  return error.message;
}

export function registerLearningRoutes(
  app: FastifyInstance,
  references: () => { timetable: TermReference[]; grades: TermReference[] } = () => ({ timetable: [], grades: [] }),
  db?: DatabaseSync,
) {
  const database = db ?? new DatabaseSync(':memory:');
  let library: LearningLibrary | undefined;
  let courseList: { id: string; name: string }[] = [];
  let suggested: string[] = [];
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
    const list = await new LearningScanner(next, currentControl).courses();
    await currentControl?.checkpoint();
    if (closed) return;
    if (persist) { await credentialFile.save(value); saved = true; }
    if (account !== value.phone) {
      library = new LearningLibrary(database, value.phone, root);
      if (!currentControl) job = initialJob();
    }
    session = next; account = value.phone; courses = list; loginError = '';
    const labels = list.map(({ id, name, classId }) => ({ id, name: name.replace(/\s*置顶\s*$/, '').trim(), classId }));
    // Only suggest the previous default on first use. An explicit empty selection is valid.
    if (library?.selected === null) {
      const { timetable, grades } = references();
      const matched = assignCourseTerms(labels, timetable, grades);
      const latest = matched.flatMap(course => course.termCode ? [course.termCode] : []).sort().at(-1);
      suggested = matched.filter(course => course.termCode === latest).map(course => course.id);
    }
    // Disambiguate only the displayed titles, keeping the original names for existing downloads.
    const counts = new Map<string, number>();
    for (const { name } of labels) counts.set(name, (counts.get(name) ?? 0) + 1);
    courseList = labels.map(({ id, name, classId }) => ({
      id, name: counts.get(name) === 1 ? name : `${name}（班级 ${classId}）`,
    }));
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
      loginError = failureMessage(error, '自动登录失败');
      if (error instanceof LearningNetworkError && error.retryable && !closed) {
        const ms = Math.min(30000 * 2 ** recoveryAttempt++, 300000);
        recoveryTimer = setTimeout(() => { void restore(); }, ms);
        recoveryTimer.unref();
      }
    } finally { busy = false; }
  };
  const directory = join(userDataDirectory('GradeArchive'), 'learning');
  const configPath = join(directory, 'downloads.json');
  let root = join(homedir(), 'Desktop', 'BJUT');
  const downloadStore = () => new DownloadStore(root, account, join(directory, 'receipts'));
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
      await mkdir(directory, { recursive: true });
      await writeFile(configPath + '.tmp', JSON.stringify(parsed.data), { mode: 0o600 });
      await rename(configPath + '.tmp', configPath);
      root = parsed.data.root;
      if (account) library = new LearningLibrary(database, account, root);
      return { ok: true };
    } finally { busy = false; }
  });
  app.get('/api/learning', async () => ({
    loggedIn: session !== null, busy, saved, phone: account, loginError,
    courses: courseList, libraryId: library?.id ?? '',
    selectedCourseIds: courseList.filter(course => (library?.selected ?? suggested).includes(course.id)).map(course => course.id),
    root, job, preferences: library?.preferences, checks: library?.checks ?? {},
  }));

  app.post('/api/learning/preferences', async (req, reply) => {
    const parsed = z.object({
      libraryId: z.string(), concurrency: z.number().int().min(1).max(6), scope: z.enum(learningScopes),
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请选择有效的并发数和下载范围' });
    if (!library || library.id !== parsed.data.libraryId) return reply.code(409).send({ message: '学习通账号或目录已变化' });
    library.setPreferences({ concurrency: parsed.data.concurrency, scope: parsed.data.scope });
    return { ok: true };
  });

  app.post('/api/learning/selection', async (req, reply) => {
    const parsed = z.object({ libraryId: z.string(), courseIds: z.array(z.string()).max(1000) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请选择有效的课程' });
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前操作完成' });
    const { libraryId, courseIds } = parsed.data;
    if (!library || library.id !== libraryId || courseIds.some(id => !courses.some(course => course.id === id))) {
      return reply.code(409).send({ message: '课程列表已变化，请刷新后再选择' });
    }
    library.select([...new Set(courseIds)]);
    return { ok: true };
  });

  app.get('/api/learning/materials', async (req, reply) => {
    const parsed = z.object({ libraryId: z.string(), courseId: z.string(), scope: scopeSchema }).safeParse(req.query);
    if (!parsed.success || !library || parsed.data.libraryId !== library.id || !courses.some(c => c.id === parsed.data.courseId)) {
      return reply.code(404).send({ message: '请重新选择课程' });
    }
    const { courseId, scope } = parsed.data;
    const views = directoryIds(courseId, scope).flatMap(id => {
      const snapshot = library?.view(id);
      if (!snapshot) return [];
      if (scope === 'materials' || id !== courseId) return [snapshot];
      // The virtual 资料 folder keeps existing on-disk paths and receipts intact.
      return [{
        checkedAt: snapshot.checkedAt,
        folders: [['资料'], ...snapshot.folders.map(path => ['资料', ...path])],
        files: snapshot.files.map(file => ({ ...file, folders: ['资料', ...file.folders] })),
      }];
    });
    if (!views.length) return reply.code(404).send({ message: '请先查询课程' });
    return {
      checkedAt: views.map(view => view.checkedAt).sort()[0],
      folders: views.flatMap(view => view.folders),
      files: views.flatMap(view => view.files),
    };
  });

  app.post('/api/learning/materials', async (req, reply) => {
    const parsed = z.object({
      libraryId: z.string(), courseId: z.string(), key: fileKey,
      action: z.enum(['mark', 'link', 'reset', 'reveal']),
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请选择有效的资料和操作' });
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前操作完成' });
    const { libraryId, courseId, key, action } = parsed.data;
    const itemDirectory = directoryIds(courseId, 'all').find(id => library?.get(id)?.sources[key]);
    const item = itemDirectory && library?.get(itemDirectory)?.sources[key];
    if (!library || library.id !== libraryId || !item || !courses.some(course => course.id === courseId)) {
      return reply.code(409).send({ message: '资料已变化，请重新查询' });
    }
    busy = true;
    try {
      const store = downloadStore();
      const before = await store.inspect(item);
      library.update(itemDirectory, key, before);
      if (action === 'reveal') {
        if (!before.path) return reply.code(409).send({ message: '本机文件已移动或更改，请重新指定' });
        await revealLearningFile(before.path);
        return { ok: true };
      }
      if (action === 'reset') await store.reset(item);
      else if (before.state === 'downloaded') return reply.code(409).send({ message: '该文件已经下载' });
      else if (action === 'mark') await store.mark(item);
      else {
        const file = await chooseLearningFile();
        if (!file) return { ok: true, cancelled: true };
        await store.link(item, file);
      }
      library.update(itemDirectory, key, await store.inspect(item));
      return { ok: true };
    } catch (error) {
      if (error instanceof Error && !('code' in error)) return reply.code(400).send({ message: error.message });
      return reply.code(500).send({ message: '无法操作本机文件，请检查文件和目录权限' });
    } finally { busy = false; }
  });
  app.post('/api/learning/login', async (req, reply) => {
    const parsed = z.object({ phone: z.string().regex(/^1\d{10}$/), password: z.string().min(1).max(256) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请输入正确的手机号和密码' });
    if (busy || occupied()) return reply.code(409).send({ message: '请等待当前操作完成' });
    busy = true;
    try { await connect(parsed.data, true); return { ok: true }; }
    catch (error) { return reply.code(400).send({ message: failureMessage(error, '学习通登录失败') }); }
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
      scope: scopeSchema,
      checkOnly: z.boolean().optional(),
      libraryId: z.string().optional(),
      itemKey: fileKey.optional(),
      itemKeys: z.array(fileKey).min(1).max(10000).optional(),
      concurrency: z.number().int().min(1).max(6).default(3),
      courseIds: z.array(z.string()).min(1).max(1000),
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ message: '请选择课程，并将并发数设为 1–6 的整数' });
    if (busy || occupied()) return reply.code(409).send({ message: '已有操作正在进行，请先继续或取消当前任务' });
    const ids = new Set(parsed.data.courseIds);
    const selected = courses.filter((course) => ids.has(course.id));
    if (selected.length !== ids.size) return reply.code(400).send({ message: '课程列表已变化，请重新登录' });
    const { itemKey, itemKeys, libraryId, scope } = parsed.data;
    if (itemKey && itemKeys) return reply.code(400).send({ message: '请选择一种下载方式' });
    const requested = new Set(itemKeys ?? (itemKey ? [itemKey] : []));
    const currentLibrary = library;
    if (!currentLibrary || (libraryId !== undefined && libraryId !== currentLibrary.id)) {
      return reply.code(409).send({ message: '学习通账号或下载目录已变化，请刷新' });
    }
    const directories = selected.length === 1 ? directoryIds(selected[0]!.id, scope) : [];
    const matches = (id: string, key: string) => !!currentLibrary.get(id)?.sources[key];
    if (requested.size && (libraryId === undefined || parsed.data.checkOnly ||
        [...requested].some(key => !directories.some(id => matches(id, key))))) {
      return reply.code(409).send({ message: '请重新选择要下载的文件' });
    }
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
        if (value && value.phone !== account) throw new Error('学习通账号已变化，请重新登录');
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
        const store = downloadStore();
        const checks = currentLibrary.checks;
        const items = new Map<string, DownloadItem>();
        currentJob.phase = 'scanning';
        let nextIndex = 0;
        const scannedDirectories = new Map<string, string>();
        const scanDirectory = async (course: LearningCourse, kind: LearningKind) => {
          const id = directoryId(course.id, kind);
          const previous = checks[id];
          const checked: CourseCheck = { missing: 0, downloaded: 0, unavailable: 0, failed: false, checking: true };
          if (previous?.revision) checked.revision = previous.revision;
          checks[id] = checked;
          const directory = new CourseDirectory();
          try {
            const pages = scanner[kind](course, signal);
            for await (const page of pages) {
              await currentControl.checkpoint();
              currentJob.unavailable += page.unavailable.length;
              checked.unavailable += page.unavailable.length;
              for (const path of page.folders) directory.addFolder(path);
              for (const name of page.unavailable) directory.addUnavailable(name, page.path);
              for (const item of page.items) {
                const key = materialKey(item);
                if (directory.items.has(key)) continue;
                const result = await currentControl.run(() => store.inspect(item));
                directory.add(item, result);
                if (result.state === 'pending') checked.missing++;
                else checked.downloaded++;
              }
            }
            await currentControl.checkpoint();
            currentLibrary.save(id, directory.snapshot());
            for (const [key, item] of directory.items) {
              if (requested.size && !requested.has(key)) continue;
              scannedDirectories.set(key, id);
              items.set(key, item);
            }
            currentJob.total = items.size;
          } catch (error) {
            if (previous?.revision) checks[id] = { ...previous, failed: true };
            else checked.failed = true;
            if (signal.aborted) throw error;
            currentJob.errors.push(`${course.name}${kind === 'materials' ? '' : kindLabels[kind]}：${failureMessage(error, '扫描失败')}`);
          } finally {
            checked.checking = false;
          }
        };
        const scanCourse = async (course: LearningCourse) => {
          activeCourses.set(course.id, course.name); updateActive(); currentJob.course = course.name;
          try {
            for (const kind of scopeKinds[scope]) {
              const id = directoryId(course.id, kind);
              if (requested.size && ![...requested].some(key => matches(id, key))) continue;
              await currentControl.checkpoint();
              await scanDirectory(course, kind);
            }
            currentJob.scannedCourses++;
          } finally {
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
        if (requested.size && items.size < requested.size && !currentJob.errors.length) {
          currentJob.errors.push('所选文件已被移除或更新，请重新选择');
        }
        currentJob.phase = 'downloading';
        // Downloads stay serial: files with identical names share a destination directory.
        for (const [key, item] of items) {
          await currentControl.checkpoint();
          currentJob.course = item.courseName; currentJob.file = item.name;
          currentJob.activeCourses = [item.courseName];
          try {
            const result = await currentControl.run(() => store.download(item, (url) => active.request(url, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
            }, true), signal));
            if (result.status === 'downloaded') {
              currentLibrary.update(scannedDirectories.get(key)!, key, { state: 'downloaded', localName: basename(result.path) });
            }
            currentJob[result.status === 'skipped' ? 'skipped' : 'downloaded']++;
          } catch (error) {
            if (signal.aborted) throw error;
            currentJob.errors.push(`${item.courseName} / ${item.name}：${failureMessage(error, '下载失败')}`);
          }
          currentJob.processed++;
        }
        await currentControl.checkpoint();
        currentJob.state = currentJob.errors.length ? 'partial' : 'completed';
      } catch (error) {
        currentJob.state = signal.aborted ? 'cancelled' : 'failed';
        if (!signal.aborted) currentJob.errors.push(failureMessage(error, '任务失败'));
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
  app.addHook('preClose', async () => {
    closed = true; clearTimeout(recoveryTimer); control?.cancel(); await task;
    if (!db) database.close();
  });
}
