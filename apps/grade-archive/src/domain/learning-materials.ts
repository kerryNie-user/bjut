export type PendingReason = 'missing' | 'modified' | 'unreadable';

export interface LearningFile {
  key: string;
  name: string;
  folders: string[];
  state: 'pending' | 'downloaded' | 'linked' | 'marked' | 'unavailable';
  localName?: string;
  pendingReason?: PendingReason;
}

export interface LearningReading {
  key: string;
  folders: string[];
}

export interface LearningMaterials {
  readings?: LearningReading[];
  checkedAt: string;
  folders: string[][];
  files: LearningFile[];
}

export type LearningFileAction = 'download' | 'mark' | 'link' | 'reset' | 'reveal';

export const learningKinds = ['materials', 'homework', 'chapters'] as const;
export type LearningKind = typeof learningKinds[number];
export const kindLabels = { materials: '资料', homework: '作业', chapters: '章节' };

// Keep the old identifiers so saved scopes and folder selections survive an upgrade.
export const learningScopes = ['none', 'materials', 'homework', 'both', 'chapters', 'materials-chapters', 'homework-chapters', 'all'] as const;
export type LearningScope = typeof learningScopes[number];
export type LearningPreferences = { concurrency: number | 'auto'; scope: LearningScope };

export const scopeKinds: Record<LearningScope, readonly LearningKind[]> = {
  none: [], materials: ['materials'], homework: ['homework'], chapters: ['chapters'],
  both: ['materials', 'homework'], 'materials-chapters': ['materials', 'chapters'],
  'homework-chapters': ['homework', 'chapters'], all: learningKinds,
};

export function toggleKind(scope: LearningScope, kind: LearningKind): LearningScope {
  const selected = new Set(scopeKinds[scope]);
  if (selected.has(kind)) selected.delete(kind);
  else selected.add(kind);
  return learningScopes.find(key => scopeKinds[key].length === selected.size && scopeKinds[key].every(k => selected.has(k)))!;
}

export function directoryId(courseId: string, kind: LearningKind) {
  return kind === 'materials' ? courseId : courseId + ':' + kind;
}

export function directoryIds(courseId: string, scope: LearningScope) {
  return scopeKinds[scope].map(kind => directoryId(courseId, kind));
}
