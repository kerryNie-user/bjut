import { renderLearning as render } from "../test-render";
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AppShell } from './AppShell';
import { LearningPage } from '../pages/LearningPage';
import { LearningProgress } from './LearningProgress';
import { LEARNING_REFRESH_EVENT, type LearningJob } from '../learning-status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('controls a query from the top bar and uses course progress after completion', async () => {
  const job: LearningJob = { state: 'running', phase: 'scanning', mode: 'check', concurrency: 3, activeCourses: ['课程甲'], scannedCourses: 1, totalCourses: 4, total: 10, processed: 0, downloaded: 0, skipped: 0, unavailable: 0, course: '', file: '', errors: [] };
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (init?.method) {
      if (input.endsWith('/pause')) job.state = 'paused';
      if (input.endsWith('/resume')) job.state = 'running';
      if (input.endsWith('/cancel')) job.state = 'cancelled';
      return Response.json({ ok: true });
    }
    return Response.json({ job });
  });
  vi.stubGlobal('fetch', fetcher);
  render(<LearningProgress />);
  fireEvent.click(await screen.findByRole('button', { name: '暂停学习通任务' }));
  fireEvent.click(await screen.findByRole('button', { name: '继续学习通任务' }));
  await screen.findByRole('button', { name: '暂停学习通任务' });
  fireEvent.click(screen.getByRole('button', { name: '取消学习通任务' }));
  expect(await screen.findByText('已取消')).toHaveClass('toast-message');
  expect(screen.queryByLabelText('学习通任务详情')).not.toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

it('reports control request errors without an unhandled rejection', async () => {
  const job = { state: 'paused', phase: 'scanning', mode: 'check', totalCourses: 3, scannedCourses: 1, errors: [] };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => input === '/api/session'
    ? Response.json({ csrfToken: 'x'.repeat(64) })
    : input.endsWith('/resume') ? Response.json({ message: '继续失败，请重试' }, { status: 500 }) : Response.json({ job })));
  render(<LearningProgress />);
  fireEvent.click(await screen.findByRole('button', { name: '继续学习通任务' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('继续失败，请重试');
  await waitFor(() => expect(screen.getByRole('button', { name: '继续学习通任务' })).toBeEnabled());
});


it('does not replace paused status with an older polling response', async () => {
  const job = { state: 'running', phase: 'scanning', mode: 'check', totalCourses: 3, scannedCourses: 1, errors: [] };
  let holdNextRead = false;
  let releaseStale: ((response: Response) => void) | undefined;
  const staleJob = structuredClone(job);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (init?.method === 'POST') { job.state = 'paused'; return Response.json({ ok: true }); }
    if (holdNextRead) { holdNextRead = false; return new Promise<Response>(resolve => { releaseStale = resolve; }); }
    return Response.json({ job });
  }));
  render(<LearningProgress />);
  await screen.findByRole('button', { name: '暂停学习通任务' });
  holdNextRead = true;
  act(() => { window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); });
  await waitFor(() => expect(releaseStale).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: '暂停学习通任务' }));
  await screen.findByRole('button', { name: '继续学习通任务' });
  await act(async () => { releaseStale!(Response.json({ job: staleJob })); });
  expect(screen.getByRole('button', { name: '继续学习通任务' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '暂停学习通任务' })).not.toBeInTheDocument();
});


it('expands current courses and failures in the top bar without adding another progress bar', async () => {
  const job = { state: 'running', phase: 'scanning', mode: 'check', concurrency: 3, totalCourses: 3, scannedCourses: 1, activeCourses: ['课程甲', '课程乙'], file: '', errors: ['课程丙：连接超时'] };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ job })));
  render(<LearningProgress />);
  const details = await screen.findByLabelText('学习通任务详情');
  expect(details).toHaveTextContent('1 项问题');
  expect(screen.queryByText('课程丙：连接超时')).not.toBeInTheDocument();
  fireEvent.click(details);
  expect(screen.getByText('课程甲')).toBeVisible();
  expect(screen.getByText('课程乙')).toBeVisible();
  expect(screen.getByText('课程丙：连接超时')).toBeVisible();
  expect(screen.getAllByRole('progressbar')).toHaveLength(1);
  fireEvent.keyDown(details, { key: 'Escape' });
  expect(screen.queryByText('课程丙：连接超时')).not.toBeInTheDocument();
  expect(details).toHaveFocus();
});

it('keeps only one task progress bar in the shell while top-bar controls remain usable', async () => {
  const job = { state: 'running', phase: 'scanning', mode: 'check', concurrency: 3, totalCourses: 2, scannedCourses: 1, activeCourses: ['课程甲'], errors: [] };
  const status = { loggedIn: true, busy: false, selectedCourseIds: ['1'], libraryId: 'active', courses: [{ id: '1', name: '课程甲' }], job };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (input.startsWith('/api/network')) return Response.json({ configured: true, state: 'online', environment: 'dorm', ssid: 'test' });
    if (input === '/api/sync-runs') return Response.json([]);
    if (init?.method) {
      if (input.endsWith('/pause')) job.state = 'paused';
      if (input.endsWith('/resume')) job.state = 'running';
      if (input.endsWith('/cancel')) job.state = 'cancelled';
      return Response.json({ ok: true });
    }
    return Response.json(status);
  }));
  render(<MemoryRouter initialEntries={['/learning']}><Routes><Route element={<AppShell />}><Route path="learning" element={<LearningPage />} /></Route></Routes></MemoryRouter>);
  const pause = await screen.findByRole('button', { name: '暂停学习通任务' });
  expect(screen.getAllByRole('progressbar')).toHaveLength(1);
  expect(within(screen.getByRole('main')).queryByRole('progressbar')).not.toBeInTheDocument();
  expect(within(screen.getByRole('main')).queryByRole('button', { name: /暂停|继续|取消/ })).not.toBeInTheDocument();
  fireEvent.click(pause);
  fireEvent.click(await screen.findByRole('button', { name: '继续学习通任务' }));
  await screen.findByRole('button', { name: '暂停学习通任务' });
  fireEvent.click(screen.getByRole('button', { name: '取消学习通任务' }));
  await screen.findByText('已取消');
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: '查询在学课程' })).toBeEnabled());
});

it('keeps polling after a slow pause crosses the polling interval', async () => {
  vi.useFakeTimers();
  const job = { state: 'running', phase: 'scanning', mode: 'check', totalCourses: 3, scannedCourses: 1, errors: [] };
  let completePause: (() => void) | undefined;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (input === '/api/session') return Response.json({ csrfToken: 'x'.repeat(64) });
    if (init?.method === 'POST') return new Promise<Response>(resolve => {
      completePause = () => { job.state = 'paused'; resolve(Response.json({ ok: true })); };
    });
    return Response.json({ job });
  }));
  await act(async () => { render(<LearningProgress />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '暂停学习通任务' })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  expect(completePause).toBeDefined();
  await act(async () => { completePause!(); });
  expect(screen.getByRole('button', { name: '继续学习通任务' })).toBeInTheDocument();
  job.state = 'running'; job.scannedCourses = 2;
  await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
  expect(screen.getByRole('button', { name: '暂停学习通任务' })).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: '课程查询进度' })).toHaveAttribute('value', '2');
});

it('忽略旧的完成记录，新的任务结束只通知一次，继续轮询也不重放', async () => {
  vi.useFakeTimers();
  const job = { state: 'completed', mode: 'check', phase: 'checked', scannedCourses: 5, totalCourses: 5, errors: [] };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ job })));
  await act(async () => { render(<LearningProgress />); });
  expect(screen.queryByText('查询完成')).toBeNull();
  job.state = 'running';
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole('progressbar')).toBeVisible();
  job.state = 'completed';
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText('查询完成')).toHaveClass('toast-message');
  expect(screen.queryByText(/5\/5/)).toBeNull();
  expect(screen.queryByLabelText('学习通任务详情')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(6200); });
  expect(screen.queryByText('查询完成')).toBeNull();
});
