import { Download, Search, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/Button';
import { learningCall as call } from '../learning-api';
import {
  ALL_TERMS, UNMATCHED_TERM, LEARNING_REFRESH_EVENT, courseTermKey,
  isLearningJobActive,
  type LearningCheck, type LearningCourse, type LearningStatus, type LearningJob,
} from '../learning-status';
import '../learning.css';

function checkText(check: LearningCheck | undefined, job: LearningJob | undefined): string {
  if (!check) return '尚未查询';
  const counts = `待下载 ${check.missing} · 已下载 ${check.downloaded}${check.unavailable ? ` · 不可下载 ${check.unavailable}` : ''}`;
  if (check.checking) return `${job?.state === 'paused' ? '已暂停' : job?.state === 'pausing' ? '正在暂停' : job?.state === 'cancelling' ? '正在取消' : '查询中'} · ${counts}`;
  if (check.failed) return `查询未完成，可重试 · ${counts}`;
  return counts;
}

export function LearningPage() {
  const [status, setStatus] = useState<LearningStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [selectedTerm, setSelectedTerm] = useState<string | null>(null);
  const [concurrency, setConcurrency] = useState(3);
  const requestVersion = useRef(0);
  const mutating = useRef(false);
  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    const next = await call('');
    if (version === requestVersion.current) setStatus(next);
  }, []);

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
        const next = await call('');
        if (alive && version === requestVersion.current) { setStatus(next); setPollError(''); }
      } catch (e) {
        if (alive && version === requestVersion.current) setPollError(e instanceof Error ? e.message : '状态获取失败');
      } finally {
        fetching = false;
        if (alive) timer = setTimeout(update, 1500);
      }
    };
    const onRefresh = () => { ++requestVersion.current; void update(); };
    window.addEventListener(LEARNING_REFRESH_EVENT, onRefresh);
    void update();
    return () => { alive = false; ++requestVersion.current; clearTimeout(timer); window.removeEventListener(LEARNING_REFRESH_EVENT, onRefresh); };
  }, []);

  const groups = useMemo(() => {
    const grouped = new Map<string, { name: string; courses: LearningCourse[] }>();
    for (const course of status?.courses ?? []) {
      const key = courseTermKey(course);
      const group = grouped.get(key) ?? { name: key === UNMATCHED_TERM ? '未匹配学期' : course.termName || key, courses: [] };
      group.courses.push(course);
      grouped.set(key, group);
    }
    return [...grouped.entries()].sort(([a], [b]) => a === UNMATCHED_TERM ? 1 : b === UNMATCHED_TERM ? -1 : b.localeCompare(a));
  }, [status?.courses]);
  const activeTerm = selectedTerm !== null && (selectedTerm === ALL_TERMS || groups.some(([key]) => key === selectedTerm))
    ? selectedTerm : groups[0]?.[0] ?? ALL_TERMS;
  const shownGroups = groups.filter(([key]) => activeTerm === ALL_TERMS || key === activeTerm);
  const visibleCourses = shownGroups.flatMap(([, group]) => group.courses);
  const job = status?.job;
  const active = isLearningJobActive(job);
  const disabled = pending || !!status?.busy || active || !status?.loggedIn;
  const queryLabel = activeTerm === ALL_TERMS ? '查询全部课程' : activeTerm === UNMATCHED_TERM ? '查询此组' : '查询本学期';

  async function start(items: LearningCourse[], checkOnly = false) {
    if (!items.length) return;
    setPending(true); setError('');
    mutating.current = true; ++requestVersion.current;
    try {
      await call('/download', { courseIds: items.map(course => course.id), ...(checkOnly ? { checkOnly: true } : {}), concurrency });
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : checkOnly ? '查询失败' : '下载失败'); }
    finally { mutating.current = false; setPending(false); window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); }
  }

  return <div className="learning-page">
    <header className="panel learning-query-bar">
      <div className="learning-query-fields">
        <label><span>学期范围</span><select aria-label="学期范围" value={activeTerm} onChange={event => setSelectedTerm(event.target.value)}>
          <option value={ALL_TERMS}>全部学期（{status?.courses.length ?? 0} 门）</option>
          {groups.map(([key, group]) => <option key={key} value={key}>{group.name}（{group.courses.length} 门）</option>)}
        </select></label>
        <label><span>并发查询</span><select aria-label="并发查询数量" value={concurrency} disabled={pending || active} onChange={event => setConcurrency(Number(event.target.value))}>
          {[1, 2, 3, 4, 5, 6].map(count => <option key={count} value={count}>{count} 门同时查询</option>)}
        </select></label>
        <Button variant="primary" disabled={disabled || visibleCourses.length === 0} onClick={() => void start(visibleCourses, true)}><Search size={14} aria-hidden="true" />{queryLabel}</Button>
        <span className="learning-visible-count">当前显示 {visibleCourses.length} 门课程</span>
      </div>
      <p className="muted">查询仅检查缺失资料；下载时保留文件夹结构，完整文件自动跳过。</p>
    </header>

    {(error || pollError) && <div className="error-banner learning-error" role="alert"><span>{error || pollError}</span>{pollError && <Button onClick={() => window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT))}><RotateCw size={13} aria-hidden="true" />重试</Button>}</div>}

    {!status && !pollError && <p className="learning-empty" role="status">正在读取课程…</p>}
    {status && !status.loggedIn && <div className="panel learning-empty" role="status"><p>{status.busy ? '正在连接学习通并读取课程…' : status.loginError || '请在设置中配置学习通账号'}</p>{!status.busy && <a href="/settings">前往账号设置</a>}</div>}
    {status?.loggedIn && !groups.length && <div className="panel learning-empty" role="status">{status.busy ? '正在读取课程…' : '当前账号暂无可查询的课程'}</div>}

    {shownGroups.map(([term, group]) => <section className="panel" key={term} aria-label={`${group.name}课程`}>
      <div className="learning-actions"><div className="learning-group-title"><h3>{group.name}</h3><span>{group.courses.length} 门课程</span></div>
        <div className="learning-group-actions">
          {activeTerm === ALL_TERMS && <Button disabled={disabled} onClick={() => void start(group.courses, true)} aria-label={`查询${group.name}资料`}><Search size={14} aria-hidden="true" />{term === UNMATCHED_TERM ? '查询此组' : '查询本学期'}</Button>}
          <Button disabled={disabled} onClick={() => void start(group.courses)}><Download size={14} aria-hidden="true" />{term === UNMATCHED_TERM ? '下载此组' : '下载本学期'}</Button>
        </div>
      </div>
      {term === UNMATCHED_TERM && <p className="muted">暂无可靠学期信息，课程保留在此组，可单独查询和下载。</p>}
      <div className="learning-courses">{group.courses.map(course => <div className="learning-course-row" key={course.id}>
        <span className="learning-course-name">{course.name}</span>
        <span className={`course-check ${status?.checks?.[course.id]?.checking ? 'checking' : ''}`} aria-live="polite">{checkText(status?.checks?.[course.id], job)}</span>
        <div className="learning-course-actions"><Button disabled={disabled} onClick={() => void start([course], true)} aria-label={`查询${course.name}资料`}><Search size={13} aria-hidden="true" />查询</Button><Button disabled={disabled} onClick={() => void start([course])} aria-label={`下载${course.name}`}><Download size={13} aria-hidden="true" />下载</Button></div>
      </div>)}</div>
    </section>)}
  </div>;
}
