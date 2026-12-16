import { ChevronRight, Download, FileText, Folder, FolderOpen, Link2, Undo2 } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LearningFile, LearningFileAction, LearningMaterials } from '../learning-status';
import { Button } from './ui/Button';
import '../material-browser.css';

interface MaterialBrowserProps {
  materials: LearningMaterials;
  disabled: boolean;
  pendingOnly: boolean;
  onAction: (item: LearningFile, action: LearningFileAction) => void;
  onViewChange: (pending: boolean) => void;
}

const labels = {
  downloaded: '已下载', linked: '已关联', marked: '已下载 · 手动标记', pending: '待下载', unavailable: '不可下载',
};
const pendingReasons = {
  modified: '本机文件有改动，重新下载会另存一份',
  missing: '原位置未找到文件',
  unreadable: '暂时无法读取本机文件',
};
const fileOrder = { downloaded: 0, linked: 0, marked: 0, unavailable: 1, pending: 2 };
const names = new Intl.Collator('zh-CN', { numeric: true });

interface Branch {
  folders: Map<string, Branch>;
  files: LearningFile[];
  total: number;
  pending: number;
}

function buildTree(materials: LearningMaterials) {
  function branch(): Branch {
    return { folders: new Map(), files: [], total: 0, pending: 0 };
  }
  const root = branch();
  function enter(path: string[], file?: LearningFile) {
    let current = root;
    for (const name of path) {
      const next = current.folders.get(name) ?? branch();
      current.folders.set(name, next);
      current = next;
      if (file) {
        current.total++;
        if (file.state === 'pending') current.pending++;
      }
    }
    if (file) current.files.push(file);
  }
  for (const path of materials.folders) enter(path);
  for (const file of materials.files) enter(file.folders, file);
  return root;
}

function FileActions({ file, disabled, onAction }: Pick<MaterialBrowserProps, 'disabled' | 'onAction'> & { file: LearningFile }) {
  const action = (name: LearningFileAction, label: string) => ({
    disabled, 'aria-label': `${label} ${file.name}`, onClick: () => onAction(file, name),
  });
  if (file.state === 'unavailable') return null;
  return <div className="material-actions">
    {file.state === 'pending' && <>
      <Button {...action('download', '下载')}><Download size={14} aria-hidden="true" />下载</Button>
      <button type="button" {...action('mark', '标记为已下载')}>标记为已下载</button>
      <button type="button" {...action('link', '指定已有文件')}><Link2 size={13} aria-hidden="true" />指定已有文件</button>
    </>}
    {(file.state === 'downloaded' || file.state === 'linked') &&
      <button type="button" {...action('reveal', '在文件夹中显示')}><FolderOpen size={14} aria-hidden="true" />在文件夹中显示</button>}
    {file.state === 'marked' && <button type="button" {...action('reset', '撤销标记')}><Undo2 size={13} aria-hidden="true" />撤销标记</button>}
    {file.state === 'linked' && <button type="button" {...action('reset', '取消关联')}>取消关联</button>}
  </div>;
}

export function MaterialBrowser({ materials, disabled, pendingOnly, onAction, onViewChange }: MaterialBrowserProps) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const root = useMemo(() => buildTree(materials), [materials]);
  const pending = useMemo(() => materials.files.filter(file => file.state === 'pending').sort((a, b) =>
    names.compare(a.folders.join(' / '), b.folders.join(' / ')) || names.compare(a.name, b.name)), [materials]);
  const browser = useRef<HTMLDivElement>(null);
  const target = useRef<string | null>(null);
  const listId = useId();

  function toggle(path: string) {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setExpanded(next);
  }

  function locate(file: LearningFile) {
    const next = new Set(expanded);
    for (let i = 1; i <= file.folders.length; ++i) next.add(JSON.stringify(file.folders.slice(0, i)));
    target.current = file.key;
    setExpanded(next);
    onViewChange(false);
  }

  useLayoutEffect(() => {
    if (pendingOnly || !target.current) return;
    const rows = browser.current?.querySelectorAll<HTMLElement>('[data-file]');
    const row = Array.from(rows ?? []).find(el => el.dataset.file === target.current);
    target.current = null;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [pendingOnly]);

  function fileRow(file: LearningFile) {
    return <li key={`file:${file.key}`} data-file={file.key} tabIndex={-1} className={`material-file is-${file.state}`}>
      <FileText size={17} aria-hidden="true" />
      <div className="material-info">
        <span>{file.name}</span>
        {pendingOnly && <button type="button" className="material-location" onClick={() => locate(file)}>
          <Folder size={12} aria-hidden="true" />{file.folders.length ? file.folders.join(' / ') : '课程根目录'}
        </button>}
        {file.pendingReason && <small>{pendingReasons[file.pendingReason]}</small>}
        {file.localName && file.localName !== file.name && <small>本机文件 · {file.localName}</small>}
      </div>
      <small className="material-state">{labels[file.state]}</small>
      <FileActions file={file} disabled={disabled} onAction={onAction} />
    </li>;
  }

  function renderFolder(folder: Branch, path: string[], id: string): React.ReactNode {
    const folders = [...folder.folders].sort(([a], [b]) => names.compare(a, b));
    const files = folder.files.toSorted((a, b) => fileOrder[a.state] - fileOrder[b.state] || names.compare(a.name, b.name));
    if (!folders.length && !files.length) return <p id={id} className="material-empty" role="status">
      {path.length ? '此文件夹为空' : '这门课程暂无资料'}
    </p>;
    return <ul id={id} className="material-list" data-depth={path.length} aria-label={path.at(-1) ?? '文件夹内容'}>
      {folders.map(([name, child], index) => {
        const childPath = [...path, name];
        const key = JSON.stringify(childPath);
        const childId = `${id}-${index}`;
        const open = expanded.has(key);
        const Icon = open ? FolderOpen : Folder;
        return <li key={key} className="material-folder-row">
          <button type="button" className="material-folder" onClick={() => toggle(key)} aria-expanded={open}
            aria-label={`${open ? '收起' : '打开'}文件夹 ${name}`} aria-controls={open ? childId : undefined}>
            <ChevronRight className="learning-chevron" size={14} aria-hidden="true" />
            <Icon className="learning-folder-icon" size={17} aria-hidden="true" />
            <span>{name}</span>
            <small>{child.total} 个文件{child.pending > 0 && ` · 待下载 ${child.pending}`}</small>
          </button>
          {open && renderFolder(child, childPath, childId)}
        </li>;
      })}
      {files.map(fileRow)}
    </ul>;
  }

  return <div ref={browser} className="material-browser">
    <header className="material-header">
      <div className="learning-switch material-switch" role="group" aria-label="资料视图">
        <button type="button" aria-pressed={!pendingOnly} onClick={() => onViewChange(false)}>文件夹</button>
        <button type="button" aria-pressed={pendingOnly} onClick={() => onViewChange(true)}>全课待下载 {pending.length}</button>
      </div>
      <small>共 {materials.files.length} 个文件 · 上次查询 {new Date(materials.checkedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
    </header>
    {pendingOnly
      ? pending.length
        ? <ul className="material-list" aria-label="全课待下载文件">{pending.map(fileRow)}</ul>
        : <p className="material-empty" role="status">这门课程没有待下载的文件</p>
      : renderFolder(root, [], listId)}
  </div>;
}
