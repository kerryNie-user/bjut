import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { LearningPage } from './LearningPage';
import { ALL_TERMS, UNMATCHED_TERM, LEARNING_REFRESH_EVENT, type LearningStatus } from '../learning-status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup(overrides: Partial<LearningStatus> = {}) {
  const status: LearningStatus = {
    loggedIn: true, busy: false,
    courses: [
      { id: 'old', name: '上一学期课程', termCode: '2025-2026-2', termName: '2025–2026 春季' },
      { id: 'new', name: '当前学期课程', termCode: '2026-2027-1', termName: '2026–2027 秋季' },
      { id: 'unknown', name: '未知学期课程', termCode: null, termName: '不可靠名称' },
    ],
    job: { state: 'idle', phase: 'idle', mode: 'check', concurrency: 3, activeCourses: [], scannedCourses: 0, totalCourses: 0, total: 0, processed: 0, downloaded: 0, skipped: 0, unavailable: 0, course: '', file: '', errors: [] },
    ...overrides,
  };
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (init?.method === 'POST') {
      if (input.endsWith('/pause')) status.job.state = 'paused';
      if (input.endsWith('/resume')) status.job.state = 'running';
      if (input.endsWith('/cancel')) status.job.state = 'cancelled';
      return Response.json({ ok: true });
    }
    return Response.json(status);
  });
  vi.stubGlobal('fetch', fetcher);
  return { status, fetcher };
}

function submitted(fetcher: ReturnType<typeof setup>['fetcher']) {
  return fetcher.mock.calls.filter(([url, init]) => url === '/api/learning/download' && init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
}

it('defaults to the newest matched semester and queries only it with the selected concurrency', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  const query = await screen.findByRole('button', { name: '查询本学期' });
  expect(screen.getByRole('combobox', { name: '学期范围' })).toHaveValue('2026-2027-1');
  expect(screen.queryByText('上一学期课程')).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: '并发查询数量' }), { target: { value: '4' } });
  fireEvent.click(query);
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['new'], checkOnly: true, concurrency: 4 }]));
});

it('downloads the displayed semester directly without selecting individual courses', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  fireEvent.click(await screen.findByRole('button', { name: '下载本学期' }));
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['new'], concurrency: 3 }]));
});

it('switches semester scope without issuing a task, then queries only that scope', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  await screen.findByRole('button', { name: '查询本学期' });
  fireEvent.change(screen.getByRole('combobox', { name: '学期范围' }), { target: { value: '2025-2026-2' } });
  expect(screen.getByText('上一学期课程')).toBeInTheDocument();
  expect(submitted(fetcher)).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: '查询本学期' }));
  await waitFor(() => expect(submitted(fetcher)).toEqual([{ courseIds: ['old'], checkOnly: true, concurrency: 3 }]));
});

it('supports all semesters, an individual group and one course without downloading', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  await screen.findByRole('button', { name: '查询本学期' });
  fireEvent.change(screen.getByRole('combobox', { name: '学期范围' }), { target: { value: ALL_TERMS } });
  fireEvent.click(screen.getByRole('button', { name: '查询2025–2026 春季资料' }));
  await waitFor(() => expect(submitted(fetcher)).toHaveLength(1));
  await waitFor(() => expect(screen.getByRole('button', { name: '查询当前学期课程资料' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '查询当前学期课程资料' }));
  await waitFor(() => expect(submitted(fetcher)).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('button', { name: '查询全部课程' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '查询全部课程' }));
  await waitFor(() => expect(submitted(fetcher)).toHaveLength(3));
  expect(submitted(fetcher)[0]).toEqual({ courseIds: ['old'], checkOnly: true, concurrency: 3 });
  expect(submitted(fetcher)[1]).toEqual({ courseIds: ['new'], checkOnly: true, concurrency: 3 });
  expect(submitted(fetcher)[2].courseIds).toEqual(['new', 'old', 'unknown']);
  expect(submitted(fetcher).every(body => body.checkOnly === true)).toBe(true);
});

it('keeps unassigned courses in an explicit unmatched group', async () => {
  const { fetcher } = setup();
  render(<LearningPage />);
  await screen.findByRole('button', { name: '查询本学期' });
  fireEvent.change(screen.getByRole('combobox', { name: '学期范围' }), { target: { value: UNMATCHED_TERM } });
  expect(screen.getByRole('heading', { name: '未匹配学期' })).toBeInTheDocument();
  expect(screen.queryByText('不可靠名称')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '查询此组' }));
  await waitFor(() => expect(submitted(fetcher)[0]).toEqual({ courseIds: ['unknown'], checkOnly: true, concurrency: 3 }));
});

it.each(['running', 'pausing', 'paused', 'cancelling'] as const)('protects active %s tasks without duplicating the top-bar progress or controls', async state => {
  const { status } = setup();
  status.job = { ...status.job, state, phase: 'scanning', totalCourses: 2, scannedCourses: 1, activeCourses: ['当前学期课程'] };
  const { container } = render(<LearningPage />);
  expect(await screen.findByRole('button', { name: '查询本学期' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下载本学期' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: '学期范围' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: '并发查询数量' })).toBeDisabled();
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
  expect(screen.getByRole('button', { name: '查询全部课程' })).toBeDisabled();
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
  await screen.findByRole('button', { name: '查询本学期' });
  holdNextRead = true;
  act(() => { window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); });
  await waitFor(() => expect(releaseStale).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: '查询本学期' }));
  await waitFor(() => expect(status.job.state).toBe('running'));
  await act(async () => { releaseStale!(Response.json(staleStatus)); });
  expect(screen.getByRole('button', { name: '查询本学期' })).toBeDisabled();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

it('does not reserve a body card after the query completes', async () => {
  const { status } = setup();
  status.job = { ...status.job, state: 'completed', phase: 'checked', totalCourses: 1, scannedCourses: 1 };
  const { container } = render(<LearningPage />);
  expect(await screen.findByRole('button', { name: '查询本学期' })).toBeEnabled();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(container.querySelector('.learning-job')).toBeNull();
  expect(screen.queryByText('资料查询完成')).not.toBeInTheDocument();
});
