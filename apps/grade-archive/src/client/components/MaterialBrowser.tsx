import { Action, Button, Checkbox, SegmentedControl } from "./ui";
import { z } from 'zod';
import { useStoredValue } from '../hooks/useStoredValue';
import { ChevronRight, Download, FileText, Folder, FolderOpen, Link2, Undo2 } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef } from 'react';
import type { LearningFile, LearningFileAction, LearningMaterials } from '../learning-status';
import type { LearningReading } from '../../domain/learning-materials';
import { ChapterReading } from './ChapterReading';
import '../material-browser.css';

interface MaterialBrowserProps {
  categoryNames?: Record<string, string>;
  prefix?: string;
  workTitle?: string | undefined;
  storageKey?: string;
  onSaveReading?: ((key: string) => void) | undefined;
  onRead?: (key: string) => Promise<string>;
  onDownloadSelected?: (keys: string[]) => void;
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
  readings: LearningReading[];
  readingCount: number;
  total: number;
  pending: string[];
}

function buildTree(materials: LearningMaterials) {
  function branch(): Branch {
    return { folders: new Map(), files: [], readings: [], readingCount: 0, total: 0, pending: [] };
  }
  const root = branch();
  function enter(item: LearningFile | LearningReading) {
    let current = root;
    for (const name of item.folders) {
      const next = current.folders.get(name) ?? branch();
      current.folders.set(name, next);
      current = next;
      if ('state' in item) {
        current.total++;
        if (item.state === 'pending') current.pending.push(item.key);
      } else {
        current.readingCount++;
      }
    }
    if ('state' in item) current.files.push(item);
    else current.readings.push(item);
  }
  for (const file of materials.files) enter(file);
  for (const reading of materials.readings ?? []) enter(reading);
  return root;
}

function folderCount({ total, pending, readingCount }: Branch) {
  if (!total) return readingCount + ' 节正文';
  if (pending.length === total) return '待下载 ' + total;
  return total + ' 个文件' + (pending.length ? ' · 待下载 ' + pending.length : '');
}

function FileActions({ file, disabled, onAction }: Pick<MaterialBrowserProps, 'disabled' | 'onAction'> & { file: LearningFile }) {
  const action = (name: LearningFileAction, label: string) => ({
    disabled, 'aria-label': `${label} ${file.name}`, onClick: () => onAction(file, name),
  });
  if (file.state === 'unavailable') return null;
  return <div className="material-actions">
    {file.state === 'pending' && <>
      <Button {...action('download', '下载')}><Download size={14} aria-hidden="true" />下载</Button>
      <Action {...action('mark', '标记为已下载')}>标记为已下载</Action>
      <Action {...action('link', '指定已有文件')}><Link2 size={13} aria-hidden="true" />指定已有文件</Action>
    </>}
    {(file.state === 'downloaded' || file.state === 'linked') &&
      <Action {...action('reveal', '在文件夹中显示')}><FolderOpen size={14} aria-hidden="true" />在文件夹中显示</Action>}
    {file.state === 'marked' && <Action {...action('reset', '撤销标记')}><Undo2 size={13} aria-hidden="true" />撤销标记</Action>}
    {file.state === 'linked' && <Action {...action('reset', '取消关联')}>取消关联</Action>}
  </div>;
}

export function MaterialBrowser({ categoryNames = {}, prefix, workTitle, storageKey, onRead, onSaveReading, onDownloadSelected, materials, disabled, pendingOnly, onAction, onViewChange }: MaterialBrowserProps) {
  // Local directory names do not change snapshot paths, expanded keys or work deep links.
  const label = (name: string) => Object.hasOwn(categoryNames, name) ? categoryNames[name]! : name;
  const location = (path: string[]) => [prefix, ...path.map((part, i) => i ? part : label(part))].filter(Boolean).join(" / ");
  const [paths, setPaths] = useStoredValue(workTitle ? undefined : storageKey, z.array(z.string()), []);
  const expanded = new Set(paths);
  const root = useMemo(() => buildTree(materials), [materials]);
  const pending = useMemo(() => materials.files.filter(file => file.state === 'pending').sort((a, b) =>
    names.compare(a.folders.join(' / '), b.folders.join(' / ')) || names.compare(a.name, b.name)), [materials]);
  const [chosen, setChosen] = useStoredValue(storageKey && storageKey + ':selected', z.array(z.string()), []);
  const checked = new Set(chosen);
  const selected = pending.map(item => item.key).filter(key => checked.has(key));
  const browser = useRef<HTMLDivElement>(null);
  const target = useRef<string | null>(null);
  const listId = useId();

  function choose(keys: string[], add: boolean) {
    const next = new Set(selected);
    for (const key of keys) {
      if (add) next.add(key);
      else next.delete(key);
    }
    setChosen([...next]);
  }

  function toggle(path: string) {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setPaths([...next]);
  }

  function locate(file: LearningFile) {
    const next = new Set(expanded);
    for (let i = 1; i <= file.folders.length; ++i) next.add(JSON.stringify(file.folders.slice(0, i)));
    target.current = file.key;
    setPaths([...next]);
    onViewChange(false);
  }

  const located = useRef(false);
  useLayoutEffect(() => {
    if(!workTitle || located.current || pendingOnly)return;
    const normalized = (name:string)=>name.trim().replace(/\s+/g,' ');
    const first = materials.files.find(file=>file.folders[0]==="作业" && file.folders[1]
      && normalized(file.folders[1])===normalized(workTitle));
    if(!first)return;
    located.current=true;
    const keys=first.folders.map((_,i)=>JSON.stringify(first.folders.slice(0,i+1)));
    target.current=first.key;
    setPaths(keys);
  }, [workTitle,materials,pendingOnly]);

  useLayoutEffect(() => {
    if (pendingOnly || !target.current) return;
    const rows = browser.current?.querySelectorAll<HTMLElement>('[data-file]');
    const row = Array.from(rows ?? []).find(el => el.dataset.file === target.current);
    if (!row) return;
    target.current = null;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [pendingOnly,paths]);

  function fileRow(file: LearningFile) {
    return <li key={`file:${file.key}`} data-file={file.key} tabIndex={-1} className={`material-file is-${file.state}`}>
      {onDownloadSelected && file.state === 'pending'
        ? <Checkbox aria-label={`选择 ${file.name}`} checked={checked.has(file.key)} disabled={disabled}
            onChange={event => choose([file.key], event.target.checked)} />
        : <FileText size={17} aria-hidden="true" />}
      <div className="material-info">
        <span>{file.name}</span>
        {pendingOnly && <Action className="material-location" onClick={() => locate(file)}>
          <Folder size={12} aria-hidden="true" />{location(file.folders) || '课程根目录'}
        </Action>}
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
    if (!folders.length && !files.length && !folder.readings.length) return <p id={id} className="material-empty" role="status">
      本次查询没有可显示的内容
    </p>;
    return <ul id={id} className="material-list" data-depth={path.length} aria-label={path.length === 1 ? label(path[0]!) : path.at(-1) ?? '文件夹内容'}>
      {onRead && (folder.readings.length > 1 || !path.length) && folder.readings.map(reading =>
        <ChapterReading key={reading.key} reading={reading} read={onRead} save={onSaveReading} disabled={disabled} asSection />)}
      {folders.map(([name, child], index) => {
        if (onRead && !child.total && !child.folders.size && child.readings.length === 1) {
          const reading = child.readings[0]!;
          return <ChapterReading key={reading.key} reading={reading} read={onRead} save={onSaveReading} disabled={disabled} asSection />;
        }
        const display = path.length ? name : label(name);
        const childPath = [...path, name];
        const key = JSON.stringify(childPath);
        const childId = `${id}-${index}`;
        const open = expanded.has(key);
        const Icon = open ? FolderOpen : Folder;
        const count = child.pending.filter(fileKey => checked.has(fileKey)).length;
        return <li key={key} className="material-folder-row">
          {onDownloadSelected && child.total > 0 && <Checkbox aria-label={`选择文件夹 ${display}`}
            disabled={disabled || !child.pending.length} checked={count > 0 && count === child.pending.length}
            ref={input => { if (input) input.indeterminate = count > 0 && count < child.pending.length; }}
            onChange={event => choose(child.pending, event.target.checked)} />}
          <Action className="material-folder" onClick={() => toggle(key)} aria-expanded={open}
            aria-label={`${open ? '收起' : '打开'}文件夹 ${display}`} aria-controls={open ? childId : undefined}>
            <span className="material-folder-label">
              <ChevronRight className="learning-chevron" size={14} aria-hidden="true" />
              <Icon className="learning-folder-icon" size={17} aria-hidden="true" />
              <span>{display}</span>
            </span>
          </Action>
          {onRead && child.readings.length === 1 && <ChapterReading key={child.readings[0]!.key} reading={child.readings[0]!} read={onRead} save={onSaveReading} disabled={disabled} />}
          <small className="material-count">{folderCount(child)}</small>
          {open && renderFolder(child, childPath, childId)}
        </li>;
      })}
      {files.map(fileRow)}
    </ul>;
  }

  return <div ref={browser} className="material-browser">
    <header className="material-header">
      <SegmentedControl className="learning-switch material-switch" aria-label="资料视图">
        <Action aria-pressed={!pendingOnly} onClick={() => onViewChange(false)}>文件夹</Action>
        <Action aria-pressed={pendingOnly} onClick={() => onViewChange(true)}>全课待下载 {pending.length}</Action>
      </SegmentedControl>
      {onDownloadSelected && <Button className="download-selected" disabled={disabled || !selected.length}
        onClick={() => onDownloadSelected(selected)}><Download size={13} />下载所选 ({selected.length})</Button>}
      <small>{materials.files.length > 0 && <>{materials.files.length} 个文件 · </>}上次查询 {new Date(materials.checkedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small>
    </header>
    {pendingOnly
      ? pending.length
        ? <ul className="material-list" aria-label="全课待下载文件">{pending.map(fileRow)}</ul>
        : <p className="material-empty" role="status">这门课程没有待下载的文件</p>
      : renderFolder(root, [], listId)}
  </div>;
}
