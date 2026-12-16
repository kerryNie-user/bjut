import { ChevronRight, Download, Folder, FolderOpen, ListChecks, RotateCw, Search } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Select } from '../components/ui/Select';
import { Button } from '../components/ui/Button';
import { LearningCoursePicker, CourseSearch, filterCourses } from '../components/LearningCoursePicker';
import { MaterialBrowser } from '../components/MaterialBrowser';
import { useLearningStatus } from '../hooks/useLearningStatus';
import { learningCall } from '../learning-api';
import {
  LEARNING_REFRESH_EVENT, type LearningCheck, type LearningCourse, type LearningFile,
  type LearningFileAction, type LearningJob, type LearningMaterials, type LearningStatus,
} from '../learning-status';
import '../learning.css';

type Submit = ReturnType<typeof useLearningStatus>['submit'];

function CourseCounts({ course, check, job, openPending }: {
  course: LearningCourse; check?: LearningCheck | undefined; job: LearningJob; openPending: () => void;
}) {
  if (!check) return <span className="course-check">尚未查询</span>;
  const progress = job.state === 'paused' ? '已暂停' : job.state === 'pausing' ? '正在暂停' : job.state === 'cancelling' ? '正在取消' : '查询中';
  return <span className={check.checking ? 'course-check checking' : 'course-check'} aria-live="polite">
    {check.checking ? progress + ' · ' : check.failed ? '查询未完成，可重试 · ' : ''}
    {check.missing && check.revision && !check.checking
      ? <button className="learning-text-action" onClick={openPending} aria-label={`查看${course.name}待下载的 ${check.missing} 项`}>待下载 {check.missing}</button>
      : <>待下载 {check.missing}</>}
    {' · '}已下载 {check.downloaded}{check.unavailable ? ` · 不可下载 ${check.unavailable}` : ''}
  </span>;
}

type CourseProps = { status: LearningStatus; course: LearningCourse; disabled: boolean; submit: Submit };

function CourseFiles({ status, course, pendingOnly, disabled, onViewChange, submit, id }: CourseProps & {
  pendingOnly: boolean; onViewChange: (pendingOnly: boolean) => void; id: string;
}) {
  const [materials, setMaterials] = useState<LearningMaterials | null>(null);
  const [readError, setReadError] = useState('');
  const [reload, setReload] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const check = status.checks?.[course.id];
  const revision = check?.revision;
  const { libraryId } = status;
  const courseId = course.id;

  useEffect(() => {
    if (!revision) return;
    let alive = true;
    setReadError('');
    void learningCall('/materials?' + new URLSearchParams({ courseId, libraryId })).then(data => {
      if (alive) setMaterials(data);
    }).catch(error => {
      if (alive) setReadError(error instanceof Error ? error.message : '无法读取资料目录');
    });
    return () => { alive = false; };
  }, [revision, libraryId, courseId, reload]);

  async function fileAction(file: LearningFile, action: LearningFileAction) {
    if (action === 'download') return void submit('/download', { courseIds: [courseId], itemKey: file.key });
    if (action === 'link') setSelecting(true);
    try { await submit('/materials', { courseId, key: file.key, action }); }
    finally { setSelecting(false); }
  }

  return <section id={id} className="learning-files" aria-label={`${course.name}资料`}>
    {readError && <div className="error-banner" role="alert">{readError}<Button onClick={() => setReload(value => value + 1)}>重试</Button></div>}
    {selecting && <p role="status" className="notice">请在系统窗口中选择已有文件。关联后会保留原文件和位置。</p>}
    {check?.failed && materials && <p className="notice">本次查询未完成，仍显示上次的完整目录。</p>}
    {materials
      ? <MaterialBrowser materials={materials} disabled={disabled || !!readError} pendingOnly={pendingOnly}
          onAction={(item, action) => void fileAction(item, action)} onViewChange={onViewChange} />
      : !readError && <p className="learning-empty" role="status">{revision || check?.checking ? '正在读取目录…' : disabled ? '暂无目录，可在当前任务结束后查询' : '暂无目录，请点击课程右侧的查询按钮'}</p>}
  </section>;
}

function CourseRow({ course, status, disabled, submit, start, clearError }: CourseProps & {
  start: (courses: LearningCourse[], checkOnly?: boolean) => void; clearError: () => void;
}) {
  const [view, setView] = useState<'folders' | 'pending' | null>(null);
  const id = useId();
  const open = view !== null;
  const Icon = open ? FolderOpen : Folder;
  const check = status.checks?.[course.id];

  function toggle() {
    clearError();
    setView(open ? null : 'folders');
    if (!open && !check?.revision && !disabled) start([course], true);
  }

  return <div className="learning-course">
    <div className="learning-course-row">
      <button type="button" className="learning-course-name" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={`${open ? '收起' : '打开'}${course.name}文件夹`} onClick={toggle}>
        <ChevronRight className="learning-chevron" size={15} aria-hidden="true" />
        <Icon className="learning-folder-icon" size={19} aria-hidden="true" />
        <span>{course.name}</span>
      </button>
      <CourseCounts course={course} check={check} job={status.job} openPending={() => { clearError(); setView('pending'); }} />
      <div className="learning-course-actions">
        <Button disabled={disabled} onClick={() => start([course], true)} aria-label={`查询${course.name}资料`}><Search size={13} />查询</Button>
        <Button disabled={disabled} onClick={() => start([course])} aria-label={`下载${course.name}`}><Download size={13} />下载</Button>
      </div>
    </div>
    {open && <CourseFiles id={id} status={status} course={course} disabled={disabled} submit={submit}
      pendingOnly={view === 'pending'} onViewChange={pending => setView(pending ? 'pending' : 'folders')} />}
  </div>;
}

const concurrencyOptions = [1, 2, 3, 4, 5, 6].map(count => ({ value: String(count), label: `${count} 门并发` }));

function CourseLibrary({ status, disabled, submit, clearError }: {
  status: LearningStatus; disabled: boolean; submit: Submit; clearError: () => void;
}) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [concurrency, setConcurrency] = useState(3);
  const selected = status.courses.filter(course => status.selectedCourseIds.includes(course.id));
  const visible = all ? filterCourses(status.courses, query) : selected;

  async function save(courseIds: string[]) {
    if (await submit('/selection', { courseIds })) {
      setEditing(false);
      setAll(false);
      setQuery('');
    }
  }

  function start(items: LearningCourse[], checkOnly = false) {
    if (!items.length) return;
    void submit('/download', { courseIds: items.map(course => course.id), ...(checkOnly ? { checkOnly: true } : {}), concurrency });
  }

  if (editing) return <LearningCoursePicker courses={status.courses} selected={status.selectedCourseIds}
    disabled={disabled} onSave={ids => void save(ids)} onCancel={() => { setEditing(false); clearError(); }} />;

  return <section className="panel learning-courses" aria-label="课程资料">
    <header className="learning-toolbar">
      <div className="learning-switch" role="group" aria-label="课程列表">
        <button aria-pressed={!all} onClick={() => setAll(false)}>在学课程 <span>{selected.length}</span></button>
        <button aria-pressed={all} onClick={() => setAll(true)}>全部课程 <span>{status.courses.length}</span></button>
      </div>
      <button type="button" className="learning-text-action" disabled={disabled} onClick={() => { setEditing(true); clearError(); }}>
        <ListChecks size={16} aria-hidden="true" />选择在学课程
      </button>
      <div className="learning-tools">
        {all ? <CourseSearch query={query} onChange={setQuery} /> : <>
          <Select aria-label="并发查询数量" value={String(concurrency)} disabled={disabled}
            onChange={value => setConcurrency(Number(value))} options={concurrencyOptions} />
          <Button variant="primary" disabled={disabled || !selected.length} onClick={() => start(selected, true)}><Search size={14} />查询在学课程</Button>
          <Button disabled={disabled || !selected.length} onClick={() => start(selected)}><Download size={14} />下载在学课程</Button>
        </>}
      </div>
    </header>

    {!visible.length && <div className="learning-empty" role="status">
      {!status.courses.length ? '当前账号暂无可查询的课程' : all ? '没有匹配的课程' : '尚未选择在学课程，点击上方“选择在学课程”即可添加。'}
    </div>}
    {visible.map(course => <CourseRow key={course.id} status={status} course={course}
      disabled={disabled} submit={submit} start={start} clearError={clearError} />)}
  </section>;
}

export function LearningPage() {
  const { status, disabled, submit, error, pollError, clearError } = useLearningStatus();
  return <div className="learning-page">
    {(error || pollError) && <div className="error-banner learning-error" role="alert">
      <span>{error || pollError}</span>
      {pollError && <Button onClick={() => window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT))}><RotateCw size={13} />重试</Button>}
    </div>}
    {!status && !pollError && <p className="learning-empty" role="status">正在读取课程…</p>}
    {status && !status.loggedIn && <div className="panel learning-empty" role="status">
      <p>{status.busy ? '正在连接学习通并读取课程…' : status.loginError || '请在设置中配置学习通账号'}</p>
      {!status.busy && <a href="/settings">前往账号设置</a>}
    </div>}
    {status?.loggedIn && <CourseLibrary key={status.libraryId} status={status} disabled={disabled} submit={submit} clearError={clearError} />}
  </div>;
}
