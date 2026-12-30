import { Action, saveBlob } from "./ui";
import { BookOpenText, ChevronRight, Download } from 'lucide-react';
import { useId, useState } from 'react';
import type { LearningReading } from '../../domain/learning-materials';

function saveText(title: string, text: string) {
  const filename = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 70) + '.txt';
  saveBlob(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }), filename);
}

export function ChapterReading({ reading, read, save, disabled, asSection = false }: {
  reading: LearningReading;
  read: (key: string) => Promise<string>;
  save?: ((key: string) => void) | undefined;
  disabled?: boolean;
  asSection?: boolean;
}) {
  const id = useId();
  const title = reading.folders.at(-1) ?? '章节';
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string>();
  const action = open ? '收起正文' : '查看正文';

  async function toggle() {
    setOpen(!open);
    if (open || busy || text !== undefined) return;
    setBusy(true);
    try {
      setText(await read(reading.key));
    } catch {
      // The page reports failed requests through the shared notification.
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  const trigger = {
    'aria-label': action + ' ' + title, 'aria-expanded': open, 'aria-controls': open ? id : undefined,
    onClick: () => void toggle(),
  };
  const preview = open && <div id={id} className="chapter-copy" aria-live="polite" aria-busy={busy}>
      {busy ? '正在读取正文…' : text ? <>
        <p>{text}</p>
        <Action className="learning-text-action" disabled={disabled} onClick={() => save ? save(reading.key) : saveText(title, text)}>
          <Download size={14} aria-hidden="true" />保存为文本
        </Action>
      </> : '本节暂无正文'}
    </div>;

  if (!asSection) return <>
    <Action className="chapter-toggle learning-text-action" {...trigger}>
      <BookOpenText size={14} aria-hidden="true" />{action}
    </Action>
    {preview}
  </>;

  return <li className="chapter-reading">
    <Action className="material-folder" {...trigger}>
      <span className="material-folder-label">
        <ChevronRight className="learning-chevron" size={14} aria-hidden="true" />
        <BookOpenText size={17} aria-hidden="true" />
        <span>{title}</span>
      </span>
      <small>{action}</small>
    </Action>
    {preview}
  </li>;
}
