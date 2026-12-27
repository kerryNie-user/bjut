import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { LearningFile, LearningMaterials, LearningPreferences } from '../../../src/domain/learning-materials.js';
import type { DownloadItem, DownloadStore } from './downloads.js';

type Source = Omit<DownloadItem, 'url' | 'text'>;
type FileStatus = Awaited<ReturnType<DownloadStore['inspect']>>;
export interface CourseCheck {
  missing: number;
  downloaded: number;
  unavailable: number;
  failed: boolean;
  checking?: boolean;
  revision?: string;
}

export interface CourseSnapshot extends LearningMaterials {
  sources: Record<string, Source>;
}

function digest(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function materialKey(item: Source) {
  return digest(item.courseId, item.id, item.version);
}

function updateFile(file: LearningFile, result: FileStatus) {
  file.state = result.state;
  if (result.localName) file.localName = result.localName;
  else delete file.localName;
  if (result.pendingReason) file.pendingReason = result.pendingReason;
  else delete file.pendingReason;
}

function summarize(snapshot: CourseSnapshot): CourseCheck {
  const check = { missing: 0, downloaded: 0, unavailable: 0, checking: false, failed: false, revision: randomUUID() };
  for (const file of snapshot.files) {
    if (file.state === 'pending') check.missing++;
    else if (file.state === 'unavailable') check.unavailable++;
    else check.downloaded++;
  }
  return check;
}

// Only a complete scan replaces the previous directory. Signed download URLs stay in the running job.
export class CourseDirectory {
  private readonly folders = new Map<string, string[]>();
  private readonly files: LearningFile[] = [];
  private readonly sources: Record<string, Source> = {};
  readonly items = new Map<string, DownloadItem>();

  addFolder(path: string[]) {
    if (path.length) this.folders.set(JSON.stringify(path), path);
  }

  addUnavailable(name: string, folders: string[]) {
    this.files.push({ key: 'unavailable-' + digest(...folders, name, String(this.files.length)), name, folders, state: 'unavailable' });
  }

  add(item: DownloadItem, result: FileStatus) {
    const key = materialKey(item);
    const { id, courseId, courseName, name, version, folders = [] } = item;
    this.items.set(key, item);
    this.sources[key] = { id, courseId, courseName, name, version, folders };
    const file: LearningFile = { key, name, folders, state: result.state };
    updateFile(file, result);
    this.files.push(file);
  }

  snapshot(): CourseSnapshot {
    return { checkedAt: new Date().toISOString(), folders: [...this.folders.values()], files: this.files, sources: this.sources };
  }
}

export class LearningLibrary {
  readonly id: string;
  private readonly owner: string;
  readonly checks: Record<string, CourseCheck> = {};
  private readonly snapshots = new Map<string, CourseSnapshot>();
  selected: string[] | null;
  preferences: LearningPreferences = { concurrency: 3, scope: 'materials' };

  constructor(private db: DatabaseSync, account: string, root: string) {
    this.owner = digest(account);
    this.id = digest(account, root);
    db.exec(`
      CREATE TABLE IF NOT EXISTS learning_preferences (
        owner TEXT PRIMARY KEY, preferences TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS learning_selections (
        owner TEXT PRIMARY KEY, course_ids TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS learning_directories (
        library TEXT NOT NULL, course_id TEXT NOT NULL, directory TEXT NOT NULL,
        PRIMARY KEY(library, course_id)
      ) STRICT;
    `);
    const saved = db.prepare('SELECT preferences FROM learning_preferences WHERE owner = ?').get(this.owner);
    if (saved) this.preferences = JSON.parse(String(saved.preferences));
    const row = db.prepare('SELECT course_ids FROM learning_selections WHERE owner = ?').get(this.owner);
    this.selected = row ? JSON.parse(String(row.course_ids)) : null;
    for (const row of db.prepare('SELECT course_id, directory FROM learning_directories WHERE library = ?').all(this.id)) {
      const id = String(row.course_id);
      const snapshot: CourseSnapshot = JSON.parse(String(row.directory));
      this.snapshots.set(id, snapshot);
      this.checks[id] = summarize(snapshot);
    }
  }

  setPreferences(preferences: LearningPreferences) {
    this.db.prepare('INSERT OR REPLACE INTO learning_preferences (owner, preferences) VALUES (?, ?)')
      .run(this.owner, JSON.stringify(preferences));
    this.preferences = preferences;
  }

  select(ids: string[]) {
    this.db.prepare('INSERT OR REPLACE INTO learning_selections (owner, course_ids) VALUES (?, ?)')
      .run(this.owner, JSON.stringify(ids));
    this.selected = ids;
  }

  get(courseId: string) {
    return this.snapshots.get(courseId);
  }

  view(courseId: string): LearningMaterials | null {
    const snapshot = this.get(courseId);
    if (!snapshot) return null;
    const { files, folders, checkedAt } = snapshot;
    return { files, folders, checkedAt };
  }

  save(courseId: string, snapshot: CourseSnapshot) {
    this.db.prepare('INSERT OR REPLACE INTO learning_directories (library, course_id, directory) VALUES (?, ?, ?)')
      .run(this.id, courseId, JSON.stringify(snapshot));
    this.snapshots.set(courseId, snapshot);
    this.checks[courseId] = summarize(snapshot);
  }

  update(courseId: string, key: string, status: FileStatus) {
    const snapshot = this.get(courseId);
    const file = snapshot?.files.find(candidate => candidate.key === key);
    if (!snapshot || !file || (file.state === status.state && file.localName === status.localName && file.pendingReason === status.pendingReason)) return;
    const failed = this.checks[courseId]?.failed ?? false;
    updateFile(file, status);
    this.save(courseId, snapshot);
    this.checks[courseId]!.failed = failed;
  }
}
