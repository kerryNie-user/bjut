import { Action, Button, CheckList, PageLink, Panel, SegmentedControl, useToast } from "../components/ui";
import { clientStorage } from "../runtime";
import { LearningFolders } from "../components/LearningFolders";
import { HomeworkList } from "../components/HomeworkList";
import { usePageLoading } from "../hooks/usePageLoading";
import { pageCache } from '../page-cache';
import { z } from 'zod';
import { directoryId, directoryIds, folderNames, kindLabels, learningKinds, learningScopes, scopeKinds, toggleKind, type LearningScope } from '../../domain/learning-materials';
import { useStoredValue } from '../hooks/useStoredValue';
import { ChevronRight, Download, Folder, FolderOpen, ListChecks, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { LearningCoursePicker, CourseSearch, filterCourses } from '../components/LearningCoursePicker';
import { MaterialBrowser } from '../components/MaterialBrowser';
import { useLearningStatus } from '../hooks/useLearningStatus';
import { learningCall } from '../learning-api';
import {
  LEARNING_REFRESH_EVENT, loadingLibrary, type LearningCheck, type LearningCourse, type LearningFile,
  type LearningFileAction, type LearningJob, type LearningMaterials, type LearningStatus,
} from '../learning-status';
import '../learning.css';

const directorySchema = z.object({
  readings: z.array(z.object({ key: z.string(), folders: z.array(z.string()) })).default([]),
  checkedAt: z.string(), folders: z.array(z.array(z.string())), files: z.array(z.object({
    key: z.string(), name: z.string(), folders: z.array(z.string()),
    state: z.enum(['pending', 'downloaded', 'linked', 'marked', 'unavailable']),
    localName: z.string().optional(), pendingReason: z.enum(['missing', 'modified', 'unreadable']).optional(),
  }).transform(({ localName, pendingReason, ...file }) => ({
    ...file, ...(localName && { localName }), ...(pendingReason && { pendingReason }),
  }))),
});
// Prior browser snapshots lacked source metadata for generated text files.
// Rebuild chapter views from the local service, keeping other saved directories.
const directoryCache = pageCache('directory', directorySchema, 'learning');
const chapterCache = pageCache('directory-with-readings', directorySchema, 'learning');

type Submit = ReturnType<typeof useLearningStatus>['submit'];

function CourseCounts({ course, check, job, pendingOpen, togglePending, incomplete }: {
  course: LearningCourse; check?: LearningCheck | undefined; job: LearningJob; incomplete: string; pendingOpen: boolean; togglePending: () => void;
}) {
  if (!check) return <span className="course-check">尚未查询</span>;
  if (check.revision && !check.checking && !check.failed && !incomplete &&
    !check.missing && !check.downloaded && !check.unavailable) {
    return <span className="course-check">{check.readings ? check.readings + ' 节正文' : '暂无内容'}</span>;
  }
  const progress = job.state === 'paused' ? '已暂停' : job.state === 'pausing' ? '正在暂停' : job.state === 'cancelling' ? '正在取消' : '查询中';
  return <span className={check.checking ? 'course-check checking' : 'course-check'} aria-live="polite">
    {check.checking ? progress + ' · ' : check.failed ? '查询未完成，可重试 · ' : incomplete}
    {check.missing && check.revision && !check.checking
      ? <Action className="learning-text-action" aria-expanded={pendingOpen} onClick={togglePending} aria-label={`查看${course.name}待下载的 ${check.missing} 项`}>待下载 {check.missing}</Action>
      : <>待下载 {check.missing}</>}
    {' · '}已下载 {check.downloaded}{check.unavailable ? ` · 不可下载 ${check.unavailable}` : ''}
  </span>;
}

function scopeCheck(status: LearningStatus, courseId: string, scope: LearningScope) {
  const ids = directoryIds(courseId, scope);
  const checks = ids.flatMap(id => status.checks?.[id] ?? []);
  if (checks.length < 2) return checks[0];
  return {
    readings: checks.reduce((n, item) => n + (item.readings ?? 0), 0),
    missing: checks.reduce((n, item) => n + item.missing, 0),
    downloaded: checks.reduce((n, item) => n + item.downloaded, 0),
    unavailable: checks.reduce((n, item) => n + item.unavailable, 0),
    failed: checks.some(item => item.failed),
    checking: checks.some(item => item.checking),
    revision: checks.map(item => item.revision).filter(Boolean).join('-'),
  };
}

type CourseProps = { workTitle?: string | undefined; scope: LearningScope; status: LearningStatus; course: LearningCourse; disabled: boolean; submit: Submit };

function CourseFiles({ workTitle, scope, status, course, pendingOnly, disabled, onViewChange, submit, id }: CourseProps & {
  pendingOnly: boolean; onViewChange: (pendingOnly: boolean) => void; id: string;
}) {
  const cacheKey = [status.libraryId, course.id, scope].join(':');
  const cache = scopeKinds[scope].includes('chapters') ? chapterCache : directoryCache;
  const [materials, setMaterials] = useState<LearningMaterials | null>(() => cache.read(cacheKey));
  const { notify, begin } = useToast();
  const [readError, setReadError] = useState(false);
  const [reload, setReload] = useState(0);
  const check = scopeCheck(status, course.id, scope);
  const revision = check?.revision;
  const { libraryId } = status;
  const courseId = course.id;
  const dirs = folderNames(status.preferences?.layout, courseId);

  useEffect(() => {
    if (!revision || status.busy) return;
    let alive = true;
    const finish = begin("materials:" + courseId, "正在读取资料目录", false);
    setReadError(false);
    void learningCall('/materials?' + new URLSearchParams({ courseId, libraryId, scope })).then(data => {
      if (!alive) return;
      const listing = directorySchema.parse(data);
      cache.write(listing, cacheKey);
      setMaterials(listing);
      finish();
    }).catch(error => {
      if (!alive) return;
      setReadError(true);
      finish({ kind: 'error', message: error instanceof Error ? error.message : '无法读取资料目录' });
    });
    return () => { alive = false; finish(); };
  }, [revision, libraryId, courseId, reload, scope, cache, cacheKey, begin, status.busy]);

  async function readChapter(key: string) {
    const finish = begin("chapter:" + courseId, "正在读取章节", false);
    try {
      const data = await learningCall('/reading', { libraryId, courseId, key });
      const text = z.object({ text: z.string() }).parse(data).text;
      finish();
      return text;
    } catch (error) {
      finish({ kind: 'error', message: error instanceof Error ? error.message : '无法读取章节正文' });
      throw error;
    }
  }

  async function fileAction(file: LearningFile, action: LearningFileAction) {
    if (action === 'download') return void submit('/download', { courseIds: [courseId], itemKey: file.key, ...(scope === 'materials' ? {} : { scope }) });
    if (action === 'link') notify({ kind: 'info', message: '请选择已有文件' });
    await submit('/materials', { courseId, key: file.key, action });
  }

  return <section id={id} className="learning-files" aria-label={`${course.name}资料`}>
    {readError && <Button onClick={() => setReload(value => value + 1)}>重新读取目录</Button>}
    {materials
      ? <MaterialBrowser workTitle={workTitle}
          categoryNames={scope === "materials" ? {} : { 资料: dirs.materials, 作业: dirs.homework, 章节: dirs.chapters }}
          prefix={scope === "materials" ? dirs.materials : ""}
          storageKey={`bjut:learning:${libraryId}:${courseId}:${scope}:folders`} materials={materials} disabled={disabled || readError} pendingOnly={pendingOnly}
          onRead={readChapter}
          onSaveReading={status.canSaveReading ? key => void submit('/reading/save', { courseId, key }) : undefined}
          onDownloadSelected={itemKeys => void submit('/download', { courseIds: [courseId], itemKeys, scope })}
          onAction={(item, action) => void fileAction(item, action)} onViewChange={onViewChange} />
      : !readError && <p className="learning-empty" role="status">{revision || check?.checking ? '正在读取目录…' : disabled ? '暂无目录，可在当前任务结束后查询' : '尚未查询'}</p>}
  </section>;
}

function CourseRow({ workTitle, scope, course, status, disabled, submit, start, focused=false }: CourseProps & {
  focused?: boolean;
  start: (courses: LearningCourse[], checkOnly?: boolean) => void;
}) {
  const [view, setView] = useStoredValue(focused ? undefined : `bjut:learning:${status.libraryId}:${course.id}:view`,
    z.enum(['folders', 'pending']).nullable(), focused?'folders':null);
  const id = useId();
  const kinds = scopeKinds[scope];
  const missing = kinds.filter(kind => !status.checks?.[directoryId(course.id, kind)]);
  const open = view !== null && kinds.length > 0;
  const Icon = open ? FolderOpen : Folder;
  const check = scopeCheck(status, course.id, scope);

  function toggle() {
    setView(open ? null : 'folders');
    if (!open && !disabled && directoryIds(course.id, scope).some(key => !status.checks?.[key]?.revision)) start([course], true);
  }

  return <div className="learning-course">
    <div className="learning-course-row">
      <Action className="learning-course-name" disabled={!kinds.length} aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={`${open ? '收起' : '打开'}${course.name}文件夹`} onClick={toggle}>
        <ChevronRight className="learning-chevron" size={15} aria-hidden="true" />
        <Icon className="learning-folder-icon" size={19} aria-hidden="true" />
        <span>{course.name}</span>
      </Action>
      {kinds.length
        ? <CourseCounts incomplete={missing.length ? missing.map(kind => kindLabels[kind]).join('、') + '未查 · ' : ''}
            course={course} check={check} job={status.job} pendingOpen={view === 'pending'}
            togglePending={() => setView(view === 'pending' ? null : 'pending')} />
        : <span className="course-check">—</span>}
      <div className="learning-course-actions">
        <LearningFolders course={course} layout={status.preferences?.layout} disabled={disabled} submit={submit} />
        <Button disabled={disabled || !kinds.length} onClick={() => start([course], true)} aria-label={`查询${course.name}${kinds.map(kind => kindLabels[kind]).join('和')}`}><Search size={13} />查询</Button>
        <Button disabled={disabled || !kinds.length} onClick={() => start([course])} aria-label={`下载${course.name}`}><Download size={13} />下载</Button>
      </div>
    </div>
    {open && <CourseFiles workTitle={workTitle} key={scope} scope={scope} id={id} status={status} course={course} disabled={disabled} submit={submit}
      pendingOnly={view === 'pending'} onViewChange={pending => setView(pending ? 'pending' : 'folders')} />}
  </div>;
}

const contentOptions = learningKinds.map(value => ({ value, label: kindLabels[value] }));

function CourseLibrary({ status, disabled, submit }: {
  status: LearningStatus; disabled: boolean; submit: Submit;
}) {
  const key = 'bjut:learning:' + status.libraryId;
  const [all, setAll] = useStoredValue(key + ':all', z.boolean(), false);
  const [query, setQuery] = useStoredValue(key + ':search', z.string(), '');
  const [editing, setEditing] = useStoredValue(key + ':editing', z.boolean(), false);
  const [scope, setScope] = useStoredValue<LearningScope>(key + ':scope', z.enum(learningScopes), status.preferences?.scope ?? 'materials');
  const writes = useRef(Promise.resolve());
  const { notify } = useToast();
  function remember(nextScope: LearningScope) {
    setScope(nextScope);
    const preferences = { scope: nextScope, libraryId: status.libraryId };
    writes.current = writes.current.then(async () => {
      await learningCall('/preferences', preferences);
    }).catch(() => notify({ kind: 'error', message: '偏好同步失败',
      action: { label: '重试', run: () => remember(nextScope) } }));
  }
  const selected = status.courses.filter(course => status.selectedCourseIds.includes(course.id));
  const visible = all ? filterCourses(status.courses, query) : selected;

  async function save(courseIds: string[]) {
    if (await submit('/selection', { courseIds })) {
      setEditing(false);
      setAll(false);
      clearDraft();
    }
  }

  function clearDraft() {
    try {
      clientStorage().removeItem(key + ':draft');
      clientStorage().removeItem(key + ':draftSearch');
    } catch { /* Storage unavailable. */ }
  }

  function start(items: LearningCourse[], checkOnly = false) {
    if (!items.length || scope === 'none') return;
    void submit('/download', { courseIds: items.map(course => course.id), ...(checkOnly ? { checkOnly: true } : {}), ...(scope === 'materials' ? {} : { scope }) });
  }

  if (editing) return <LearningCoursePicker storageKey={key} courses={status.courses} selected={status.selectedCourseIds}
    disabled={disabled} onSave={ids => void save(ids)} onCancel={() => { setEditing(false); clearDraft(); }} />;

  return <Panel className="learning-courses" aria-label="课程资料">
    <header className="learning-toolbar">
      <SegmentedControl className="learning-switch" aria-label="课程列表">
        <Action disabled={!status.loggedIn} aria-pressed={!all} onClick={() => setAll(false)}>在学课程 <span>{selected.length}</span></Action>
        <Action disabled={!status.loggedIn} aria-pressed={all} onClick={() => setAll(true)}>全部课程 <span>{status.courses.length}</span></Action>
      </SegmentedControl>
      <Button className="learning-pick" disabled={disabled} onClick={() => setEditing(true)}>
        <ListChecks size={16} aria-hidden="true" />选择在学课程
      </Button>
      <div className="learning-tools">
        {all ? <CourseSearch query={query} onChange={setQuery} /> : <>
          <Button variant="primary" disabled={disabled || scope === 'none' || !selected.length} onClick={() => start(selected, true)}><Search size={14} />查询在学课程</Button>
          <Button disabled={disabled || scope === 'none' || !selected.length} onClick={() => start(selected)}><Download size={14} />下载在学课程</Button>
        </>}
      </div>
    </header>
    <div className="learning-options">
      <CheckList aria-label="查询与下载内容" options={contentOptions} selected={scopeKinds[scope]} disabled={disabled}
        summary={scope === 'all' ? '全部内容' : scopeKinds[scope].map(kind => kindLabels[kind]).join('、') || '选择内容'}
        onToggle={kind => remember(toggleKind(scope, kind))} />
      <LearningFolders layout={status.preferences?.layout} disabled={disabled} submit={submit} />
    </div>

    {!status.loggedIn && <div className="learning-empty" role="status">
      <p>{status.busy ? '正在读取课程…' : status.loginError || '请在设置中配置学习通账号'}</p>
      {!status.busy && <PageLink href="/settings#learning-account">前往账号设置</PageLink>}
    </div>}
    {status.loggedIn && !visible.length && <div className="learning-empty" role="status">
      {!status.courses.length ? '当前账号暂无可查询的课程' : all ? '没有匹配的课程' : '尚未选择在学课程'}
    </div>}
    {visible.map(course => <CourseRow scope={scope} key={course.id} status={status} course={course}
      disabled={disabled} submit={submit} start={start} />)}
  </Panel>;
}

export function LearningPage() {
  const { status, disabled, submit, pollError } = useLearningStatus();
  const { notify } = useToast();
  useEffect(() => {
    if (pollError) notify({ kind: 'error', message: pollError,
      action: { label: '重试', run: () => window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT)) } });
  }, [notify, pollError]);
  usePageLoading(!status && !pollError);
  const base = status ?? loadingLibrary;
  const names = base.preferences?.layout?.courses;
  const library = !names ? base : { ...base, courses: base.courses.map(course => {
    const alias = names[course.id]?.name;
    return alias ? { ...course, name: alias, originalName: course.name } : course;
  }) };
  const params=new URLSearchParams(location.search);
  const [tab,setTab]=useStoredValue("bjut:learning:view",z.enum(["files","work"]),"files");
  const [focus,setFocus]=useState(()=>({id:params.get("courseId"),workTitle:"",scope:z.enum(learningKinds).safeParse(params.get("scope")).data??"materials"}));
  const course=library.courses.find(c=>c.id===focus.id);
  function reset(){
    setFocus({id:null,scope:"materials",workTitle:""});
    const url=new URL(location.href);
    url.searchParams.delete("courseId");url.searchParams.delete("scope");
    history.replaceState(history.state,"",url);
  }
  return <div className="learning-page">
    <SegmentedControl className="learning-switch learning-tabs" aria-label="学习通视图">
      <Action aria-pressed={tab==="files"&&!course} onClick={()=>{reset();setTab("files")}}>资料目录</Action>
      <Action aria-pressed={tab==="work"&&!course} onClick={()=>{reset();setTab("work")}}>作业清单</Action>
    </SegmentedControl>
    <div aria-hidden={!status || undefined} inert={!status}>
      {course?<Panel className="learning-courses">
        <header className="learning-toolbar"><h3>{focus.workTitle||kindLabels[focus.scope]}</h3><Action className="learning-text-action" onClick={reset}>返回{tab==="work"?"作业清单":"资料目录"}</Action></header>
        <CourseRow workTitle={focus.workTitle} key={course.id+focus.scope} course={course} scope={focus.scope} status={library} disabled={disabled} submit={submit} focused
          start={(_,checkOnly=false)=>void submit("/download",{courseIds:[course.id],scope:focus.scope,checkOnly})}/>
      </Panel>:tab==="work"?<HomeworkList key={library.libraryId} libraryId={library.libraryId} courses={library.courses} showFiles={(id,workTitle)=>{
        setFocus({id,workTitle,scope:"homework"});
        if(!disabled&&!library.checks?.[directoryId(id,"homework")]?.revision)
          void submit("/download",{courseIds:[id],scope:"homework",checkOnly:true});
      }}/>
      :<CourseLibrary key={library.libraryId} status={library} disabled={disabled} submit={submit} />}
    </div>
  </div>;
}
