import { useLearningStatus } from '../hooks/useLearningStatus';
import { isLearningJobActive, learningJobProgress, learningJobTitle } from '../learning-status';
import '../learning.css';

export function LearningProgress() {
  const { status, pending, control } = useLearningStatus();
  const job = status?.job;
  if (!job || !isLearningJobActive(job)) return null;
  const progress = learningJobProgress(job);
  const currentCourses = job.activeCourses?.length ? job.activeCourses : job.course ? [job.course] : [];
  return <div className="learning-top-progress">
    <div className="download-status">
      <div className="learning-progress-status" role="status" aria-label="学习通任务进度">
        <span className={job.state === 'running' ? 'status-dot working' : 'status-dot'} />
        <span>{learningJobTitle(job)} · {progress.value}/{progress.total}</span>
        <progress aria-label={progress.label} max={Math.max(progress.total, 1)} value={progress.value} />
      </div>
      {job.state === 'running' && <button disabled={pending} aria-label="暂停学习通任务" onClick={() => void control('pause')}>暂停</button>}
      {(job.state === 'paused' || job.state === 'pausing') && <button disabled={pending} aria-label="继续学习通任务" onClick={() => void control('resume')}>继续</button>}
      <button disabled={pending || job.state === 'cancelling'} aria-label="取消学习通任务" onClick={() => void control('cancel')}>取消</button>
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
          {currentCourses.length > 0 && <div><h4>当前处理课程</h4><ul>{currentCourses.map((course, index) => <li key={index}>{course}</li>)}</ul></div>}
          {job.file && <p className="learning-task-file">当前文件：{job.file}</p>}
          {!!job.errors?.length && <div className="learning-task-errors"><h4>未完成原因</h4><ul>{job.errors.map((message, index) => <li key={index}>{message}</li>)}</ul></div>}
        </div>
      </details>
    </div>
  </div>;
}
