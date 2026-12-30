import { renderLearning as render } from "../test-render";
import { screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { LearningPage } from './LearningPage';
import { LEARNING_REFRESH_EVENT, type LearningStatus, type LearningMaterials } from '../learning-status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup(overrides: Partial<LearningStatus> = {}) {
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  const status: LearningStatus = {
    loggedIn: true, busy: false,
    selectedCourseIds: ['new'], libraryId: 'saved-library',
    courses: [
      { id: 'old', name: '往期课程' },
      { id: 'new', name: '当前学期课程' },
      { id: 'unknown', name: '选修课程' },
    ],
    job: { state: 'idle', phase: 'idle', mode: 'check', concurrency: 3, activeCourses: [], scannedCourses: 0, totalCourses: 0, total: 0, processed: 0, downloaded: 0, skipped: 0, unavailable: 0, course: '', file: '', errors: [] },
    ...overrides,
  };
  const materials: LearningMaterials = {
    checkedAt: '2026-12-15T08:32:23Z', folders: [['子目录']],
    files: [{ key: 'k1', name: '讲义.pdf', state: 'pending', folders: ['子目录'] }],
  };
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (input.startsWith('/api/learning/materials?')) return Response.json(materials);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (input.endsWith('/reading')) return Response.json({ text: '只读正文示例' });
      if (input.endsWith('/reading/save')) return Response.json({ saved: true });
      if (input.endsWith('/selection')) status.selectedCourseIds = body.courseIds;
      if (input.endsWith('/materials')) {
        materials.files[0]!.state = body.action === 'mark' ? 'marked' : body.action === 'link' ? 'linked' : 'pending';
        status.checks!.new!.revision += '-next';
      }
      if (input.endsWith('/pause')) status.job.state = 'paused';
      if (input.endsWith('/resume')) status.job.state = 'running';
      if (input.endsWith('/cancel')) status.job.state = 'cancelled';
      return Response.json({ ok: true });
    }
    return Response.json(status);
  });
  vi.stubGlobal('fetch', fetcher);
  return { status, fetcher, materials };
}

function submitted(fetcher: ReturnType<typeof setup>['fetcher']) {
  return fetcher.mock.calls.filter(([url, init]) => url === '/api/learning/download' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
}

it('只查询已选课程，并发由服务端读取，没有学期选择', async () => {
  const { fetcher } = setup({ selectedCourseIds: ['old', 'unknown'] });
  render(<LearningPage />);
  const query = await screen.findByRole('button', { name: '查询在学课程' });
  expect(screen.queryByRole('combobox', { name: '学期范围' })).toBeNull();
  expect(screen.queryByText('当前学期课程')).toBeNull();
  expect(screen.queryByRole('combobox', { name: '并发查询数量' })).toBeNull();
  fireEvent.click(query);
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['old', 'unknown'], checkOnly: true, libraryId: 'saved-library' }]));
});

it('搜索和保存选课不触发下载，批量下载只包含新选择', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '选择在学课程' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '当前学期课程' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '选修' } });
  fireEvent.click(screen.getByRole('checkbox', { name: '选修课程' }));
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  const download = await screen.findByRole('button', { name: '下载在学课程' });
  expect(screen.getByText('选修课程')).toBeVisible();
  expect(screen.queryByText('当前学期课程')).toBeNull();
  expect(submitted(fetcher)).toEqual([]);
  fireEvent.click(download);
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['unknown'], libraryId: 'saved-library' }]));
});

it('允许清空选择，仍能从全部课程打开未查询的文件夹，首次仅查目录', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '选择在学课程' }));
  fireEvent.click(screen.getByRole('button', { name: '清空选择' }));
  fireEvent.click(screen.getByRole('button', { name: '保存选择' }));
  expect(await screen.findByRole('button', { name: '查询在学课程' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /全部课程/ }));
  fireEvent.click(screen.getByRole('button', { name: '打开往期课程文件夹' }));
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['old'], checkOnly: true, libraryId: 'saved-library' }]));
});

const checked = { new: { missing: 1, downloaded: 0, unavailable: 0, failed: false, revision: 'r' } };

it('多门课程可同时展开，展开内容紧随各自课名，收起一门不影响其他课程', async () => {
  const { fetcher } = setup({ selectedCourseIds: ['old', 'new'], checks: { ...checked, old: { ...checked.new } } });
  render(<LearningPage />);
  const a = await screen.findByRole('button', { name: '打开往期课程文件夹' });
  const b = screen.getByRole('button', { name: '打开当前学期课程文件夹' });
  expect(a).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(a);
  fireEvent.click(b);
  expect(await screen.findAllByRole('region', { name: /课程资料$/ })).toHaveLength(3);
  await waitFor(() => expect(screen.getAllByRole('button', { name: '打开文件夹 子目录' })).toHaveLength(2));
  for (const course of [a, b]) {
    expect(course).toHaveAttribute('aria-expanded', 'true');
    expect(course.parentElement!.nextElementSibling).toHaveAttribute('id', course.getAttribute('aria-controls'));
  }
  fireEvent.click(a);
  expect(a).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: '往期课程资料' })).toBeNull();
  expect(screen.getByRole('region', { name: '当前学期课程资料' })).toBeVisible();
  expect(submitted(fetcher)).toEqual([]);
});

it('展开后点击待下载可切换到全课视图，再切回原有的目录展开状态', async () => {
  const { fetcher } = setup({ checks: structuredClone(checked) });
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '打开当前学期课程文件夹' }));
  fireEvent.click(await screen.findByRole('button', { name: '打开文件夹 子目录' }));
  fireEvent.click(screen.getByRole('button', { name: '查看当前学期课程待下载的 1 项' }));
  expect(screen.getByRole('list', { name: '全课待下载文件' })).toHaveTextContent('讲义.pdf');
  fireEvent.click(screen.getByRole('button', { name: '文件夹' }));
  expect(screen.getByRole('button', { name: '收起文件夹 子目录' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText('讲义.pdf')).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => url.startsWith('/api/learning/materials?'))).toHaveLength(1);
});

it('从待下载数量直达文件，提交单项下载并保留课程和版本标识', async () => {
  const { fetcher } = setup({ checks: structuredClone(checked) });
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '查看当前学期课程待下载的 1 项' }));
  fireEvent.click(await screen.findByRole('button', { name: '下载 讲义.pdf' }));
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['new'], itemKey: 'k1', libraryId: 'saved-library' }]));
});

it('在目录中标记、撤销、关联已有文件后保留浏览路径', async () => {
  const { fetcher } = setup({ checks: structuredClone(checked) });
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '打开当前学期课程文件夹' }));
  for (const name of ['打开文件夹 子目录', '标记为已下载 讲义.pdf', '撤销标记 讲义.pdf', '指定已有文件 讲义.pdf']) {
    fireEvent.click(await screen.findByRole('button', { name }));
  }
  expect(await screen.findByText('已关联')).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/materials')).map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
    ['mark','reset','link'].map(action => ({ libraryId: 'saved-library', courseId: 'new', key: 'k1', action })));
  expect(submitted(fetcher)).toEqual([]);
});

it.each(['running', 'pausing', 'paused', 'cancelling'] as const)('protects active %s tasks without duplicating the top-bar progress or controls', async state => {
  const { status } = setup();
  status.job = { ...status.job, state, phase: 'scanning', totalCourses: 2, scannedCourses: 1, activeCourses: ['当前学期课程'] };
  const { container } = render(<LearningPage />);
  expect(await screen.findByRole('button', { name: '查询在学课程' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下载在学课程' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '选择在学课程' })).toBeDisabled();
  expect(screen.queryByRole('combobox', { name: '并发查询数量' })).toBeNull();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(container.querySelector('.learning-job')).toBeNull();
  expect(screen.queryByRole('button', { name: /暂停|继续|取消/ })).not.toBeInTheDocument();
});

it('keeps per-course partial results but leaves task details in the top bar', async () => {
  const { status } = setup({ checks: { new: { missing: 3, downloaded: 1, unavailable: 2, failed: true } } });
  status.job = { ...status.job, state: 'partial', phase: 'checked', totalCourses: 2, scannedCourses: 2, errors: ['上一学期课程：连接超时'] };
  render(<LearningPage />);
  expect(await screen.findByText('查询未完成，可重试 · 待下载 3 · 已下载 1 · 不可下载 2')).toBeInTheDocument();
  expect(screen.queryByText('部分课程查询未完成')).not.toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.queryByText('上一学期课程：连接超时')).not.toBeInTheDocument();
});

it('shows partial counts while a course is being checked', async () => {
  setup({ checks: { new: { missing: 2, downloaded: 3, unavailable: 0, failed: false, checking: true } } });
  render(<LearningPage />);
  expect(await screen.findByText('查询中 · 待下载 2 · 已下载 3')).toBeInTheDocument();
});

it('does not offer a task when there are no courses', async () => {
  setup({ courses: [] });
  render(<LearningPage />);
  expect(await screen.findByText('当前账号暂无可查询的课程')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '查询在学课程' })).toBeDisabled();
});


it('ignores a late idle polling response after starting a query', async () => {
  const { status, fetcher } = setup();
  let holdNextRead = false;
  let releaseStale: ((response: Response) => void) | undefined;
  const staleStatus = structuredClone(status);
  fetcher.mockImplementation(async (input, init) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (init?.method === 'POST') { status.job.state = 'running'; return Response.json({ ok: true }); }
    if (holdNextRead) { holdNextRead = false; return new Promise<Response>(resolve => { releaseStale = resolve; }); }
    return Response.json(status);
  });
  render(<LearningPage />);
  await screen.findByRole('button', { name: '查询在学课程' });
  holdNextRead = true;
  act(() => { window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); });
  await waitFor(() => expect(releaseStale).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: '查询在学课程' }));
  await waitFor(() => expect(status.job.state).toBe('running'));
  await act(async () => { releaseStale!(Response.json(staleStatus)); });
  expect(screen.getByRole('button', { name: '查询在学课程' })).toBeDisabled();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

it('does not reserve a body card after the query completes', async () => {
  const { status } = setup();
  status.job = { ...status.job, state: 'completed', phase: 'checked', totalCourses: 1, scannedCourses: 1 };
  const { container } = render(<LearningPage />);
  expect(await screen.findByRole('button', { name: '查询在学课程' })).toBeEnabled();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(container.querySelector('.learning-job')).toBeNull();
  expect(screen.queryByText('资料查询完成')).not.toBeInTheDocument();
});

it('刷新后恢复下载范围和展开的文件夹，切换资料库时隔离', async () => {
  const { status, fetcher } = setup({ checks: structuredClone(checked) });
  const page = render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '打开当前学期课程文件夹' }));
  fireEvent.click(await screen.findByRole('button', { name: '打开文件夹 子目录' }));
  page.unmount();
  const next = render(<LearningPage />);
  expect(await screen.findByText('讲义.pdf')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '查询与下载内容' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: '作业' })).toBeEnabled());
  fireEvent.click(screen.getByRole('checkbox', { name: '作业' }));
  next.unmount();
  const again = render(<LearningPage />);
  await waitFor(() => expect(screen.getByRole('button', { name: '下载在学课程' })).toBeEnabled());
  const content = screen.getByRole('button', { name: '查询与下载内容' });
  expect(content).toHaveTextContent('资料、作业');
  fireEvent.click(content);
  expect(await screen.findByRole('checkbox', { name: '作业' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '资料' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '章节' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '下载在学课程' }));
  await waitFor(() => expect(submitted(fetcher)[0]).toMatchObject({ scope: 'both' }));
  again.unmount();
  status.libraryId = 'other';
  render(<LearningPage />);
  await waitFor(() => expect(screen.getByRole('button', { name: '查询与下载内容' })).toHaveTextContent(/^资料$/));
});

it('三种内容独立勾选，清空时禁用查询下载，单选章节不请求资料和作业', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  const content = await screen.findByRole('button', { name: '查询与下载内容' });
  expect(screen.queryByRole('checkbox', { name: '资料' })).toBeNull();
  fireEvent.click(content);
  fireEvent.click(await screen.findByRole('checkbox', { name: '资料' }));
  expect(content).toHaveTextContent('选择内容');
  expect(screen.getByRole('button', { name: '查询在学课程' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下载在学课程' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: '章节' }));
  expect(content).toHaveTextContent('章节');
  fireEvent.click(content);
  expect(screen.queryByRole('checkbox', { name: '章节' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '查询在学课程' }));
  await waitFor(() => expect(submitted(fetcher)[0]).toMatchObject({ scope: 'chapters', checkOnly: true }));
});

it("自动登录暂时失败时保留原课程，但禁用下载直到重新连接", async () => {
  const { status } = setup();
  const first = render(<LearningPage />);
  await screen.findByText("当前学期课程");
  first.unmount();
  sessionStorage.clear();
  const previous = { ...status };
  Object.assign(status, { loggedIn: false, libraryId: "", courses: [], selectedCourseIds: [], loginError: "连接超时" });
  render(<LearningPage />);
  await screen.findByRole("alert");
  expect(screen.getByText("当前学期课程")).toBeVisible();
  const button = screen.getByRole("button", { name: "下载在学课程" });
  expect(button).toBeDisabled();
  Object.assign(status, previous, { loginError: "" });
  await act(async () => { window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); });
  expect(button).toBeEnabled();
});

it('待下载列表再次点击原入口时收起', async () => {
  setup({ checks: structuredClone(checked) });
  render(<LearningPage />);
  const pending = await screen.findByRole('button', { name: '查看当前学期课程待下载的 1 项' });
  fireEvent.click(pending);
  expect(await screen.findByRole('list', { name: '全课待下载文件' })).toBeVisible();
  fireEvent.click(pending);
  expect(pending).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('list', { name: '全课待下载文件' })).toBeNull();
});

it('仅按下保存才导出正文，传递资料库和章节标识，不发送正文或文件路径', async () => {
  const { fetcher, materials } = setup({
    canSaveReading: true, preferences: { scope: 'chapters', concurrency: 'auto' },
    checks: { 'new:chapters': { ...checked.new, readings: 1, missing: 0 } },
  });
  materials.files = [];
  materials.folders = [['章节', '第1节']];
  materials.readings = [{ key: 'chapter1', folders: ['章节', '第1节'] }];
  const saves = () => fetcher.mock.calls.filter(([url]) => url.endsWith('/reading/save'));
  render(<LearningPage />);
  const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
  await press('打开当前学期课程文件夹');
  await press('打开文件夹 章节');
  await press('查看正文 第1节');
  expect(await screen.findByText('只读正文示例')).toBeVisible();
  expect(saves()).toHaveLength(0);
  await press('保存为文本');
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(JSON.parse(String(saves()[0]![1]?.body))).toEqual({
    courseId: 'new', libraryId: 'saved-library', key: 'chapter1',
  });
  expect(submitted(fetcher)).toEqual([]);
});
