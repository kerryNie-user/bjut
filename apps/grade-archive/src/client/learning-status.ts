export type { LearningFile, LearningMaterials, LearningFileAction } from '../domain/learning-materials';

export interface LearningCourse {
  id: string;
  name: string;
  originalName?: string | undefined;
}

export interface LearningCheck {
  missing: number;
  readings?: number;
  downloaded: number;
  unavailable: number;
  failed: boolean;
  checking?: boolean;
  revision?: string;
}

export interface LearningJob {
  state: 'idle' | 'running' | 'pausing' | 'paused' | 'cancelling' | 'completed' | 'partial' | 'cancelled' | 'failed';
  phase: string;
  mode?: 'check' | 'download';
  concurrency?: number;
  activeCourses?: string[];
  scannedCourses: number;
  totalCourses: number;
  total: number;
  processed: number;
  downloaded: number;
  skipped: number;
  unavailable: number;
  course: string;
  file: string;
  errors: string[];
}

export interface LearningStatus {
  canSaveReading?: boolean;
  preferences?: import('../domain/learning-materials').LearningPreferences;
  checks?: Record<string, LearningCheck>;
  loggedIn: boolean;
  busy: boolean;
  loginError?: string;
  vaultWarning?: string;
  courses: LearningCourse[];
  selectedCourseIds: string[];
  libraryId: string;
  job: LearningJob;
}

export const loadingLibrary: LearningStatus = {
  libraryId: '', loggedIn: false, busy: true, selectedCourseIds: [], courses: [],
  job: { state: 'idle', phase: 'idle', scannedCourses: 0, totalCourses: 0, total: 0,
    processed: 0, downloaded: 0, skipped: 0, unavailable: 0, course: '', file: '', errors: [] },
};

export const LEARNING_REFRESH_EVENT = 'bjut:learning-refresh';

export function isLearningJobActive(job: LearningJob | undefined | null): boolean {
  return !!job && ['running', 'pausing', 'paused', 'cancelling'].includes(job.state);
}

export function learningJobTitle(job: LearningJob): string {
  if (job.state === 'pausing') return '正在暂停';
  if (job.state === 'paused') return '已暂停';
  if (job.state === 'cancelling') return '正在取消';
  if (job.state === 'cancelled') return '已取消';
  if (job.state === 'failed') return job.mode === 'check' ? '查询失败' : '下载失败';
  if (job.state === 'partial') return job.mode === 'check' || job.phase === 'checked' ? '部分课程查询未完成' : '部分下载未完成';
  if (job.state === 'completed') return job.mode === 'check' || job.phase === 'checked' ? '查询完成' : '下载完成';
  return ({ connecting: '正在连接学习通', scanning: '正在查询课程', downloading: '正在下载资料' } as Record<string, string>)[job.phase] ?? '正在处理';
}

export function learningJobProgress(job: LearningJob) {
  const courses = job.mode === 'check' || ['connecting', 'scanning', 'checked'].includes(job.phase);
  return {
    value: (courses ? job.scannedCourses : job.processed) ?? 0,
    total: (courses ? job.totalCourses : job.total) ?? 0,
    unit: courses ? '门课程' : '个文件',
    label: courses ? '课程查询进度' : '文件下载进度',
  };
}
