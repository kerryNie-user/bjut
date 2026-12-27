import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LearningMaterials } from '../../../src/domain/learning-materials.js';
import type { MaterialPage } from './scanner.js';
import { registerLearningRoutes } from './routes.js';

const mock = vi.hoisted(() => ({
  dir: '', phone: '', version: '', interrupted: false, scan: 0,
  request: vi.fn<(url: string) => Promise<Response>>(),
  pick: vi.fn<() => Promise<string | null>>(),
  reveal: vi.fn<(path: string) => Promise<void>>(),
}));
vi.mock('../platform/paths.js', () => ({ userDataDirectory: () => mock.dir }));
vi.mock('./credentials.js', () => ({ LearningCredentialFile: class {
  async read() { return { phone: mock.phone, password: 'test' }; }
  async save({ phone }: { phone: string }) { mock.phone = phone; }
} }));
vi.mock('./session.js', () => ({ LearningSession: class {
  async login() {}
  request = mock.request;
} }));
vi.mock('./file-picker.js', () => ({ chooseLearningFile: mock.pick, revealLearningFile: mock.reveal }));
vi.mock('./scanner.js', () => ({ LearningScanner: class {
  async courses() {
    return [
      { id: '1', name: '数据库' },
      { id: '2', name: '选修课', classId: '204' },
      { id: '3', name: '选修课 置顶', classId: '307' },
    ];
  }
  async *chapters(course: { id: string; name: string }): AsyncGenerator<MaterialPage> {
    const path = ['章节', '1 概述'];
    yield { path, folders: [path], unavailable: [], items: [{
      courseId: course.id, courseName: course.name, folders: path, id: 'chapter:1:0:text',
      name: '正文.txt', version: 'v1', text: '章节内容', url: '',
    }] };
  }
  async *homework(course: { id: string; name: string }): AsyncGenerator<MaterialPage> {
    const path = ['作业', '实验'];
    yield { path, folders: [path], unavailable: [], items: [{
      courseId: course.id, courseName: course.name, folders: path, id: 'work:1:text',
      name: '题目.txt', version: 'v1', text: '题面内容', url: '',
    }] };
  }
  async *materials(course: { id: string; name: string }): AsyncGenerator<MaterialPage> {
    const scan = ++mock.scan;
    const source = (id: string, name: string, folders: string[]) => ({
      courseId: course.id, courseName: course.name, id, name, folders, version: mock.version,
      url: `https://materials.example.test/${id}?signature=${scan}`,
    });
    yield { path: [], folders: [['课件'], ['空目录']], unavailable: [], items: [source('1', '大纲.pdf', [])] };
    if (mock.interrupted) throw new Error('目录读取中断');
    const item = source('2', '讲义.pdf', ['课件']);
    yield { path: ['课件'], folders: [], unavailable: ['限阅.pdf'], items: [item, item] };
    yield { path: ['空目录'], folders: [], unavailable: [], items: [] };
  }
} }));

let app: FastifyInstance;
let database: DatabaseSync;
let root: string;
let libraryId: string;
const status = async () => (await app.inject('/api/learning')).json();
const post = (path: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/learning/' + path, payload });
const materials = (id = libraryId) =>
  app.inject({ method: 'GET', url: '/api/learning/materials', query: { libraryId: id, courseId: '1' } });
const action = (key: string, action: string) => post('materials', { libraryId, courseId: '1', key, action });
const select = (courseIds: string[]) => post('selection', { libraryId, courseIds });

async function openApp() {
  app = Fastify();
  registerLearningRoutes(app, () => ({
    timetable: [{ name: '数据库', termCode: '2026-2027-1', termName: '秋季' }], grades: [],
  }), database);
  await app.ready();
  await vi.waitFor(async () => expect(await status()).toMatchObject({ busy: false, loggedIn: true, root }), { interval: 5 });
  libraryId = (await status()).libraryId;
}

async function run(options: Record<string, unknown> = { checkOnly: true }, state = 'completed') {
  const started = await post('download', { libraryId, courseIds: ['1'], ...options });
  expect(started.statusCode).toBe(202);
  await vi.waitFor(async () => expect((await status()).job.state).toBe(state), { interval: 5, timeout: 2000 });
  const { job } = await status();
  expectPrivate(job);
  return job;
}

function expectPrivate(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain('materials.example.test');
  expect(text).not.toContain(JSON.stringify(mock.dir).slice(1, -1));
}

async function view() {
  const response = await materials();
  expect(response.statusCode).toBe(200);
  const result = response.json<LearningMaterials>();
  expectPrivate(result);
  expect(result).not.toHaveProperty('sources');
  expectPrivate(database.prepare('SELECT directory FROM learning_directories').all());
  return result;
}

beforeEach(async () => {
  mock.dir = await mkdtemp(join(tmpdir(), 'bjut-materials-'));
  mock.phone = '13800000000';
  mock.scan = 0; mock.version = 'v1'; mock.interrupted = false;
  mock.request.mockReset().mockImplementation(async () => new Response('notes'));
  mock.pick.mockReset().mockResolvedValue(null);
  mock.reveal.mockReset().mockResolvedValue(undefined);
  root = join(mock.dir, 'downloads');
  await mkdir(join(mock.dir, 'learning'));
  await writeFile(join(mock.dir, 'learning', 'downloads.json'), JSON.stringify({ root }));
  database = new DatabaseSync(':memory:');
  await openApp();
});
afterEach(async () => {
  await app.close();
  database.close();
  await rm(mock.dir, { recursive: true, force: true });
});

it('按账号保存自选课程和空选择，重启后仍能浏览上次成功查询的完整目录', async () => {
  expect((await status()).selectedCourseIds).toEqual(['1']);
  expect((await status()).courses).toEqual([
    { id: '1', name: '数据库' }, { id: '2', name: '选修课（班级 204）' }, { id: '3', name: '选修课（班级 307）' },
  ]);
  expect((await select(['unknown'])).statusCode).toBe(409);
  expect((await select(['2', '2'])).statusCode).toBe(200);
  expect((await materials()).statusCode).toBe(404);
  await run();
  const snapshot = await view();
  expect(snapshot.folders).toEqual([['课件'], ['空目录']]);
  expect(snapshot.files).toHaveLength(3);
  expect(snapshot.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '大纲.pdf', folders: [], state: 'pending' }),
    expect.objectContaining({ name: '讲义.pdf', folders: ['课件'], state: 'pending' }),
    expect.objectContaining({ name: '限阅.pdf', folders: ['课件'], state: 'unavailable' }),
  ]));
  const original = libraryId;
  await app.close();
  await openApp();
  expect(libraryId).toBe(original);
  expect(await view()).toEqual(snapshot);
  expect(await status()).toMatchObject({
    selectedCourseIds: ['2'], checks: { '1': { missing: 2, downloaded: 0, unavailable: 1 } },
  });
  expect((await post('login', { phone: '13900000000', password: 'test' })).statusCode).toBe(200);
  const other = await status();
  expect(other.libraryId).not.toBe(original);
  expect(other).toMatchObject({ selectedCourseIds: ['1'], checks: {} });
  expect((await materials()).statusCode).toBe(404);
  expect((await materials(other.libraryId)).statusCode).toBe(404);
  expect((await select([])).statusCode).toBe(409);
  expect((await action(snapshot.files[0]!.key, 'mark')).statusCode).toBe(409);
  libraryId = other.libraryId;
  expect((await select([])).statusCode).toBe(200);
  await app.close();
  await openApp();
  expect((await status()).selectedCourseIds).toEqual([]);
  expect((await post('login', { phone: '13800000000', password: 'test' })).statusCode).toBe(200);
  expect((await status()).selectedCourseIds).toEqual(['2']);
  expect(mock.scan).toBe(1);
});

it('单文件下载只使用重查得到的目标链接，更新版本后拒绝旧选择', async () => {
  await run();
  const itemKey = (await view()).files.find(file => file.name === '讲义.pdf')!.key;
  expect((await post('download', { libraryId, itemKey, courseIds: ['1', '2'] })).statusCode).toBe(409);
  expect((await post('download', { libraryId, itemKey, courseIds: ['2'] })).statusCode).toBe(409);
  expect(await run({ itemKey })).toMatchObject({ total: 1, processed: 1, downloaded: 1 });
  expect(mock.request.mock.calls.map(([url]) => url)).toEqual(['https://materials.example.test/2?signature=2']);
  const path = join(root, '数据库', '课件', '讲义.pdf');
  expect(await readFile(path, 'utf8')).toBe('notes');
  const snapshot = await view();
  expect(snapshot.files.find(file => file.key === itemKey)).toMatchObject({ state: 'downloaded', localName: '讲义.pdf' });
  expect((await status()).checks['1']).toMatchObject({ missing: 1, downloaded: 1 });
  mock.version = 'v2';
  expect(await run({ itemKey }, 'partial')).toMatchObject({ total: 0, downloaded: 0 });
  expect((await view()).files.some(file => file.key === itemKey)).toBe(false);
  expect((await action(itemKey, 'mark')).statusCode).toBe(409);
  expect(mock.request).toHaveBeenCalledOnce();
  expect(await readFile(path, 'utf8')).toBe('notes');
});

it('手动标记和已有文件关联均可撤销，批量下载会跳过，关联失效后重查恢复待下载', async () => {
  await run();
  const files = (await view()).files;
  const a = files.find(f => f.name === '大纲.pdf')!.key;
  const b = files.find(f => f.name === '讲义.pdf')!.key;
  const existing = join(mock.dir, '自存.pdf');
  await writeFile(existing, 'old');
  expect((await post('materials', { libraryId, courseId: '1', key: b, action: 'link', path: existing })).statusCode).toBe(400);
  expect(mock.pick).not.toHaveBeenCalled();
  expect((await action(a, 'mark')).statusCode).toBe(200);
  expect((await action(b, 'link')).json()).toMatchObject({ cancelled: true });
  expect((await status()).checks['1']).toMatchObject({ missing: 1, downloaded: 1 });
  mock.pick.mockResolvedValue(existing);
  expect((await action(b, 'link')).json()).toEqual({ ok: true });
  expect((await action(b, 'reveal')).json()).toEqual({ ok: true });
  expect(mock.reveal).toHaveBeenCalledWith(existing);
  await app.close();
  await openApp();
  expect(await run({})).toMatchObject({ downloaded: 0, skipped: 2 });
  expect(mock.request).not.toHaveBeenCalled();
  const saved = await view();
  expect(saved.files.find(f => f.key === a)?.state).toBe('marked');
  expect(saved.files.find(f => f.key === b)).toMatchObject({ state: 'linked', localName: '自存.pdf' });
  expect((await action(a, 'reset')).statusCode).toBe(200);
  expect((await action(b, 'reset')).statusCode).toBe(200);
  expect(await readFile(existing, 'utf8')).toBe('old');
  expect((await status()).checks['1']).toMatchObject({ missing: 2, downloaded: 0 });
  expect((await action(b, 'link')).statusCode).toBe(200);
  await writeFile(existing, 'new');
  await run();
  const invalidated = (await view()).files.find(f => f.key === b);
  expect(invalidated?.state).toBe('pending');
  expect(invalidated).not.toHaveProperty('localName');
  expect((await action(b, 'reveal')).statusCode).toBe(409);
  expect(mock.reveal).toHaveBeenCalledOnce();
  expect(await readFile(existing, 'utf8')).toBe('new');
});

it('下载中断不覆盖本机同名文件，重试成功后保留两份文件', async () => {
  await run();
  const itemKey = (await view()).files.find(file => file.name === '大纲.pdf')!.key;
  const target = join(root, '数据库', '大纲.pdf');
  await mkdir(join(root, '数据库'), { recursive: true });
  await writeFile(target, 'existing');
  mock.request.mockResolvedValueOnce(new Response('short', { headers: { 'content-length': '42' } }));
  const failed = await run({ itemKey }, 'partial');
  expect(failed).toMatchObject({ downloaded: 0, processed: 1 });
  expect(failed.errors).toHaveLength(1);
  expect((await view()).files.find(file => file.key === itemKey)?.state).toBe('pending');
  expect(await readFile(target, 'utf8')).toBe('existing');
  expect(await run({ itemKey })).toMatchObject({ downloaded: 1, processed: 1 });
  const saved = (await view()).files.find(file => file.key === itemKey)!;
  expect(saved.state).toBe('downloaded');
  expect(saved.localName).not.toBe('大纲.pdf');
  expect(await readFile(join(root, '数据库', saved.localName!), 'utf8')).toBe('notes');
  expect(await readFile(target, 'utf8')).toBe('existing');
});

it('扫描中断时保留上次完整目录，目录切换后隔离资料状态', async () => {
  await run();
  const snapshot = await view();
  mock.version = 'v2'; mock.interrupted = true;
  expect(await run({}, 'partial')).toMatchObject({ downloaded: 0 });
  expect(mock.request).not.toHaveBeenCalled();
  expect(await view()).toEqual(snapshot);
  expect((await status()).checks['1']).toMatchObject({ missing: 2, unavailable: 1, failed: true });
  expect((await select(['2'])).statusCode).toBe(200);
  expect((await post('settings', { root: join(mock.dir, 'second') })).statusCode).toBe(200);
  const next = await status();
  expect(next).toMatchObject({ selectedCourseIds: ['2'], checks: {} });
  expect((await materials(next.libraryId)).statusCode).toBe(404);
  expect((await post('download', { courseIds: ['1'], libraryId })).statusCode).toBe(409);
  expect((await post('settings', { root })).statusCode).toBe(200);
  expect(await view()).toEqual(snapshot);
});

it('本机目录不可写时隐藏路径，仍可重试待下载项', async () => {
  await run();
  const itemKey = (await view()).files.find(file => file.name === '大纲.pdf')!.key;
  await writeFile(root, 'not a directory');
  const failed = await run({ itemKey }, 'partial');
  expect(failed.errors[0]).toContain('文件权限');
  expect(mock.request).not.toHaveBeenCalled();
  expect((await view()).files.find(file => file.key === itemKey)?.state).toBe('pending');
});

it('合并浏览两类内容，选择单份作业时不下载课件，也不会覆盖资料目录', async () => {
  await run({ scope: 'both', checkOnly: true });
  const combined = (await app.inject({ method: 'GET', url: '/api/learning/materials',
    query: { courseId: '1', libraryId, scope: 'both' } })).json<LearningMaterials>();
  expect(combined.folders).toContainEqual(['资料', '课件']);
  expect(combined.folders).toContainEqual(['作业', '实验']);
  expect(mock.request).not.toHaveBeenCalled();
  const itemKey = combined.files.find(file => file.name === '题目.txt')!.key;
  expect(await run({ scope: 'both', itemKey })).toMatchObject({ downloaded: 1, total: 1 });
  expect(mock.request).not.toHaveBeenCalled();
  expect(await readFile(join(root, '数据库', '作业', '实验', '题目.txt'), 'utf8')).toBe('题面内容');
  expect(await run({ scope: 'homework' })).toMatchObject({ skipped: 1, downloaded: 0 });
  expect((await status()).checks).toMatchObject({ '1': { missing: 2 }, '1:homework': { downloaded: 1 } });
  expect((await view()).files.every(file => file.name !== '题目.txt')).toBe(true);
});

it('跨资料和作业勾选下载，拒绝不在范围内的文件', async () => {
  await run({ scope: 'both', checkOnly: true });
  const { files } = (await app.inject({ method: 'GET', url: '/api/learning/materials',
    query: { courseId: '1', libraryId, scope: 'both' } })).json<LearningMaterials>();
  const itemKeys = files.filter(file => ['大纲.pdf', '题目.txt'].includes(file.name)).map(file => file.key);
  expect(itemKeys).toHaveLength(2);
  expect((await post('download', { libraryId, courseIds: ['1'], scope: 'homework', itemKeys })).statusCode).toBe(409);
  expect(await run({ scope: 'both', itemKeys })).toMatchObject({ downloaded: 2, total: 2 });
  expect(mock.request).toHaveBeenCalledTimes(1);
  expect((await status()).checks['1']).toMatchObject({ missing: 1, downloaded: 1 });
});

it('并发和内容偏好重启后保留，按账号隔离', async () => {
  expect((await post('preferences', { libraryId, scope: 'both', concurrency: 6 })).statusCode).toBe(200);
  expect((await post('preferences', { libraryId, scope: 'both', concurrency: 7 })).statusCode).toBe(400);
  await app.close();
  await openApp();
  expect((await status()).preferences).toEqual({ scope: 'both', concurrency: 6 });
  const previous = libraryId;
  await post('login', { phone: '13900000000', password: 'other' });
  expect((await status()).preferences).toEqual({ scope: 'materials', concurrency: 3 });
  expect((await post('preferences', { libraryId: previous, scope: 'both', concurrency: 1 })).statusCode).toBe(409);
});

it('勾选章节及其他范围只下载指定文件，支持单独标记，空选不得发起任务', async () => {
  expect((await post('download', { libraryId, courseIds: ['1'], scope: 'none' })).statusCode).toBe(400);
  await run({ scope: 'all', checkOnly: true });
  const list = async (scope: string) => (await app.inject({ method: 'GET', url: '/api/learning/materials',
    query: { courseId: '1', libraryId, scope } })).json<LearningMaterials>();
  const all = await list('all');
  expect(all.folders).toEqual(expect.arrayContaining([['资料'], ['章节', '1 概述'], ['作业', '实验']]));
  const key = all.files.find(item => item.name === '正文.txt')!.key;
  expect((await post('download', { libraryId, courseIds: ['1'], scope: 'both', itemKeys: [key] })).statusCode).toBe(409);
  expect((await action(key, 'mark')).statusCode).toBe(200);
  expect((await list('chapters')).files[0]?.state).toBe('marked');
  expect((await action(key, 'reset')).statusCode).toBe(200);
  expect((await list('materials-chapters')).files.some(file => file.name === '题目.txt')).toBe(false);
  const files = (await list('homework-chapters')).files;
  expect(files).toHaveLength(2);
  expect(await run({ scope: 'all', itemKeys: files.map(file => file.key) })).toMatchObject({ downloaded: 2, total: 2 });
  expect(await readFile(join(root, '数据库', '章节', '1 概述', '正文.txt'), 'utf8')).toBe('章节内容');
  expect(mock.request).not.toHaveBeenCalled();
  expect((await status()).checks['1']).toMatchObject({ missing: 2 });
});
