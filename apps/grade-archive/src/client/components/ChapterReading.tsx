import { BookOpenText, ChevronRight, Download } from 'lucide-react';
import { useId, useState } from 'react';
import type { LearningReading } from '../../domain/learning-materials';

function saveText(title: string, text: string) {
  const link = document.createElement('a');
  link.download = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 70) + '.txt';
  link.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }));
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ChapterReading({ reading, read, asSection = false }: {
  reading: LearningReading;
  read: (key: string) => Promise<string>;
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
        <button type="button" className="learning-text-action" onClick={() => saveText(title, text)}>
          <Download size={14} aria-hidden="true" />保存为文本
        </button>
      </> : '本节暂无正文'}
    </div>;

  if (!asSection) return <>
    <button type="button" className="chapter-toggle learning-text-action" {...trigger}>
      <BookOpenText size={14} aria-hidden="true" />{action}
    </button>
    {preview}
  </>;

  return <li className="chapter-reading">
    <button type="button" className="material-folder" {...trigger}>
      <span className="material-folder-label">
        <ChevronRight className="learning-chevron" size={14} aria-hidden="true" />
        <BookOpenText size={17} aria-hidden="true" />
        <span>{title}</span>
      </span>
      <small>{action}</small>
    </button>
    {preview}
  </li>;
}
