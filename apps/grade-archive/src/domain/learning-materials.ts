export type PendingReason = 'missing' | 'modified' | 'unreadable';

export interface LearningFile {
  key: string;
  name: string;
  folders: string[];
  state: 'pending' | 'downloaded' | 'linked' | 'marked' | 'unavailable';
  localName?: string;
  pendingReason?: PendingReason;
}

export interface LearningMaterials {
  checkedAt: string;
  folders: string[][];
  files: LearningFile[];
}

export type LearningFileAction = 'download' | 'mark' | 'link' | 'reset' | 'reveal';
