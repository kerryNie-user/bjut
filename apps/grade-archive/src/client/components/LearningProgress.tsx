import { useEffect, useRef, useState } from 'react';
import { learningCall } from '../learning-api';
import { LEARNING_REFRESH_EVENT, isLearningJobActive, learningJobProgress, learningJobTitle, type LearningJob } from '../learning-status';
import '../learning.css';

export function LearningProgress() {
  const [job, setJob] = useState<LearningJob | null>(null);
  const [hidden, setHidden] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const requestVersion = useRef(0);
  const mutating = useRef(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    const poll = async () => {
      if (fetching || mutating.current) return;
      fetching = true;
      clearTimeout(timer);
      const version = ++requestVersion.current;
      try {
        const result = await learningCall('');
        if (alive && version === requestVersion.current) { setJob(result.job); if (isLearningJobActive(result.job)) setHidden(false); }
      } catch { /* The page shows status-fetch errors; keep the last known task visible here. */ }
      finally { fetching = false; if (alive) timer = setTimeout(poll, 1000); }
    };
    const onRefresh = () => { ++requestVersion.current; void poll(); };
    window.addEventListener(LEARNING_REFRESH_EVENT, onRefresh);
    void poll();
    return () => { alive = false; ++requestVersion.current; clearTimeout(timer); window.removeEventListener(LEARNING_REFRESH_EVENT, onRefresh); };
  }, []);

  async function control(action: 'pause' | 'resume' | 'cancel') {
    setPending(true); setError('');
    mutating.current = true; const version = ++requestVersion.current;
    try {
      await learningCall(`/${action}`, {});
      const next = await learningCall('');
      if (version === requestVersion.current) setJob(next.job);
    } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试'); }
    finally { mutating.current = false; setPending(false); window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)); }
  }

  if (!job || job.state === 'idle' || hidden) return null;
  const active = isLearningJobActive(job);
  const progress = learningJobProgress(job);
  const currentCourses = job.activeCourses?.length ? job.activeCourses : job.course ? [job.course] : [];
  return <div className="learning-top-progress">
    <div className="download-status">
      <div className="learning-progress-status" role="status" aria-label="学习通任务进度">
        <span className={job.state === 'running' ? 'status-dot working' : 'status-dot'} />
        <span>{learningJobTitle(job)} · {progress.value}/{progress.total}</span>
        {active && <progress aria-label={progress.label} max={Math.max(progress.total, 1)} value={progress.value} />}
      </div>
      {job.state === 'running' && <button disabled={pending} aria-label="暂停学习通任务" onClick={() => void control('pause')}>暂停</button>}
      {(job.state === 'paused' || job.state === 'pausing') && <button disabled={pending} aria-label="继续学习通任务" onClick={() => void control('resume')}>继续</button>}
      {active && <button disabled={pending || job.state === 'cancelling'} aria-label="取消学习通任务" onClick={() => void control('cancel')}>取消</button>}
      <details className="learning-task-details" onKeyDown={event => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary aria-label="学习通任务详情">{job.errors?.length ? `${job.errors.length} 项问题` : '详情'}</summary>
        <div className="learning-task-popover">
          <h3>{learningJobTitle(job)}</h3>
          <p>已完成 {progress.value} / {progress.total} {progress.unit}{job.concurrency ? ` · ${job.concurrency} 路并发查询` : ''}</p>
          {job.state === 'pausing' && <p>等待已发出的请求或当前文件处理结束，进度会保留。</p>}
          {job.state === 'paused' && <p>进度已保留，继续后从暂停处接着处理。</p>}
          {job.state === 'cancelling' && <p>正在停止任务，已完成的结果会保留。</p>}
          {active && currentCourses.length > 0 && <div><h4>当前处理课程</h4><ul>{currentCourses.map((course, index) => <li key={index}>{course}</li>)}</ul></div>}
          {active && job.file && <p className="learning-task-file">当前文件：{job.file}</p>}
          {!!job.errors?.length && <div className="learning-task-errors"><h4>未完成原因</h4><ul>{job.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></div>}
        </div>
      </details>
      {!active && <button aria-label="关闭任务进度" onClick={() => { setHidden(true); setError(''); }}>×</button>}
    </div>
    {error && <span className="learning-control-error" role="alert">{error}</span>}
  </div>;
}
