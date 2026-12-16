import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LearningJobControl } from './job-control.js';

const mock = vi.hoisted(() => ({
  scanPage: vi.fn<(id: string, page: number, signal: AbortSignal) => Promise<void>>(),
  login: vi.fn<(control?: LearningJobControl) => Promise<void>>(),
  downloaded: vi.fn(async () => false),
  download: vi.fn(async () => ({ status: 'downloaded', path: '/tmp/资料.pdf' })),
  write: vi.fn(async () => {}),
}));
vi.mock('node:fs/promises', () => {
  const fs = { readFile: vi.fn(async () => { throw new Error('no config'); }),
    mkdir: vi.fn(async () => {}), writeFile: mock.write, rename: vi.fn(async () => {}) };
  return { ...fs, default: fs };
});
vi.mock('./credentials.js', () => ({ LearningCredentialFile: class {
  async read() { return { phone: '13800000000', password: 'test' }; }
  async save() {}
} }));
vi.mock('./session.js', () => ({ LearningSession: class {
  login(_phone: string, _password: string, control?: LearningJobControl) { return mock.login(control); }
} }));
vi.mock('./scanner.js', () => ({ LearningScanner: class {
  constructor(_session: unknown, private control?: LearningJobControl) {}
  async courses() { return ['1', '2', '3', '4', '5'].map((id) => ({ id, name: '课程' + id })); }
  async *materials(course: { id: string; name: string }, signal: AbortSignal) {
    for (let page = 1; page <= 2; page++) {
      await this.control!.run(() => mock.scanPage(course.id, page, signal));
      yield { path: [], folders: [], unavailable: [], items: [{ id: course.id + '-' + page, courseId: course.id, courseName: course.name, name: '资料.pdf', version: '1', url: 'https://example.test' }] };
    }
  }
} }));
vi.mock('./downloads.js', () => ({ DownloadStore: class {
  async inspect() { return { state: await mock.downloaded() ? 'downloaded' : 'pending' }; }
  download = mock.download;
} }));
import { registerLearningRoutes } from './routes.js';

const apps: FastifyInstance[] = [];
const held: Array<{ id: string; page: number; resolve: () => void; reject: (error: Error) => void }> = [];
const status = async (app: FastifyInstance) => (await app.inject('/api/learning')).json();
const post = (app: FastifyInstance, path: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url: '/api/learning' + path, payload });
const until = (assertion: () => void | Promise<void>) => vi.waitFor(assertion, { interval: 5, timeout: 2000 });
async function ready() {
  const app = Fastify(); apps.push(app); registerLearningRoutes(app); await app.ready();
  await until(async () => expect((await status(app)).busy).toBe(false));
  return app;
}
function holdPages() {
  mock.scanPage.mockImplementation((id, page) => new Promise<void>((resolve, reject) => held.push({ id, page, resolve, reject })));
}
function releaseAll() { for (const request of held.splice(0)) request.resolve(); }
beforeEach(() => {
  mock.scanPage.mockReset().mockResolvedValue(undefined);
  mock.login.mockReset().mockResolvedValue(undefined);
  mock.downloaded.mockClear(); mock.download.mockClear(); mock.write.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  releaseAll();
  for (const app of apps.splice(0)) await app.close();
});

it('scans courses concurrently up to the requested limit and restricts the course scope', async () => {
  const app = await ready(); holdPages();
  expect((await post(app, '/download', { courseIds: ['1', '2', '4'], checkOnly: true, concurrency: 2 })).statusCode).toBe(202);
  await until(() => expect(held).toHaveLength(2));
  expect(held.map((request) => request.id)).toEqual(['1', '2']);
  expect((await status(app)).job).toMatchObject({ mode: 'check', concurrency: 2, totalCourses: 3 });
  // The third course cannot start until one of the first two finishes both pages.
  held.splice(0, 1)[0]!.resolve();
  await until(() => expect(held.some((request) => request.id === '1' && request.page === 2)).toBe(true));
  expect(held.every((request) => ['1', '2'].includes(request.id))).toBe(true);
  held.splice(held.findIndex((request) => request.id === '1'), 1)[0]!.resolve();
  await until(() => expect(held.some((request) => request.id === '4')).toBe(true));
  expect((await status(app)).checks['1']).toMatchObject({ missing: 2, checking: false, failed: false });
  mock.scanPage.mockResolvedValue(undefined); releaseAll();
  await until(async () => expect((await status(app)).job.state).toBe('completed'));
  expect(mock.scanPage.mock.calls.every(([id]) => ['1', '2', '4'].includes(id))).toBe(true);
  expect(mock.download).not.toHaveBeenCalled();
});

it('pauses after in-flight pages, blocks mutations while paused and resumes without rescanning', async () => {
  const app = await ready(); holdPages();
  await post(app, '/download', { courseIds: ['1', '2', '3'], checkOnly: true, concurrency: 2 });
  await until(() => expect(held).toHaveLength(2));
  expect((await post(app, '/pause')).statusCode).toBe(200);
  expect((await status(app)).job.state).toBe('pausing');
  releaseAll();
  await until(async () => expect((await status(app)).job.state).toBe('paused'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mock.scanPage).toHaveBeenCalledTimes(2);
  for (const [path, payload] of [
    ['/download', { courseIds: ['4'] }], ['/settings', { root: '/tmp/other-downloads' }],
    ['/login', { phone: '13800000000', password: 'test' }], ['/restore', {}],
  ] as const) expect((await post(app, path, payload)).statusCode).toBe(409);
  mock.scanPage.mockResolvedValue(undefined);
  expect((await post(app, '/resume')).statusCode).toBe(200);
  await until(async () => expect((await status(app)).job.state).toBe('completed'));
  expect(mock.scanPage.mock.calls.map(([id, page]) => id + ':' + page).sort()).toEqual(['1:1', '1:2', '2:1', '2:2', '3:1', '3:2']);
});

it('cancels a paused task and allows a fresh task without stale worker updates', async () => {
  const app = await ready(); holdPages();
  await post(app, '/download', { courseIds: ['1', '2'], checkOnly: true });
  await until(() => expect(held).toHaveLength(2));
  await post(app, '/pause'); releaseAll();
  await until(async () => expect((await status(app)).job.state).toBe('paused'));
  await post(app, '/cancel');
  await until(async () => expect((await status(app)).job.state).toBe('cancelled'));
  mock.scanPage.mockResolvedValue(undefined);
  await post(app, '/download', { courseIds: ['5'], checkOnly: true });
  await until(async () => expect((await status(app)).job.state).toBe('completed'));
  const result = await status(app);
  expect(result.job).toMatchObject({ scannedCourses: 1, totalCourses: 1, total: 2 });
  expect(result.checks['5']).toMatchObject({ missing: 2, failed: false });
  expect(result.checks['1'].failed).toBe(true);
});

it('keeps cancellation pending until every in-flight worker settles', async () => {
  const app = await ready(); holdPages();
  await post(app, '/download', { courseIds: ['1', '2'], checkOnly: true, concurrency: 2 });
  await until(() => expect(held).toHaveLength(2));
  await post(app, '/cancel');
  held.splice(0, 1)[0]!.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect((await status(app)).job.state).toBe('cancelling');
  expect((await post(app, '/download', { courseIds: ['3'] })).statusCode).toBe(409);
  releaseAll();
  await until(async () => expect((await status(app)).job.state).toBe('cancelled'));
});

it('isolates a failed course, keeps earlier checks and marks incomplete results', async () => {
  const app = await ready();
  await post(app, '/download', { courseIds: ['5'], checkOnly: true });
  await until(async () => expect((await status(app)).job.state).toBe('completed'));
  mock.scanPage.mockImplementation(async (id) => { if (id === '2') throw new Error('连接中断'); });
  await post(app, '/download', { courseIds: ['1', '2'], checkOnly: true });
  await until(async () => expect((await status(app)).job.state).toBe('partial'));
  const result = await status(app);
  expect(result.checks['1']).toMatchObject({ missing: 2, failed: false, checking: false });
  expect(result.checks['2']).toMatchObject({ failed: true, checking: false });
  expect(result.checks['5']).toMatchObject({ missing: 2, failed: false });
  expect(result.job.errors).toEqual(['课程2：连接中断']);
});

it.each([0, 7, 1.5, '3'])('rejects invalid concurrency %s', async (concurrency) => {
  const app = await ready();
  expect((await post(app, '/download', { courseIds: ['1'], concurrency })).statusCode).toBe(400);
  expect(mock.scanPage).not.toHaveBeenCalled();
});

it('can cancel while reconnecting before any course is scanned', async () => {
  const app = await ready();
  mock.login.mockImplementation(async (control) => control!.run(() => new Promise<void>((_resolve, reject) => {
    control!.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  })));
  await post(app, '/download', { courseIds: ['1'], checkOnly: true });
  await until(() => expect(mock.login).toHaveBeenCalledTimes(2));
  await post(app, '/pause');
  expect((await status(app)).job).toMatchObject({ state: 'pausing', phase: 'connecting' });
  await post(app, '/cancel');
  await until(async () => expect((await status(app)).job.state).toBe('cancelled'));
  expect(mock.scanPage).not.toHaveBeenCalled();
});

it('holds the task lock while a download directory update is being persisted', async () => {
  const app = await ready();
  let release!: () => void;
  mock.write.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  const update = post(app, '/settings', { root: '/tmp/bjut-test-downloads' }).then((response) => response.statusCode);
  await until(() => expect(mock.write).toHaveBeenCalledOnce());
  expect((await post(app, '/download', { courseIds: ['1'] })).statusCode).toBe(409);
  release(); expect(await update).toBe(200);
});
