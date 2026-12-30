import { useState } from "react";
import { BookOpenText, Folder, FolderCog, NotebookPen, Pencil, RotateCcw } from "lucide-react";
import { Action, Button, Checkbox, ControlLabel, Dialog, Form, IconButton, Input } from "./ui";
import { folderNames, kindLabels, learningKinds, type FolderNames, type LearningLayout } from "../../domain/learning-materials";
import type { LearningCourse } from "../learning-status";
import type { useLearningStatus } from "../hooks/useLearningStatus";

type Props = {
  course?: LearningCourse;
  layout: LearningLayout | undefined;
  disabled: boolean;
  submit: ReturnType<typeof useLearningStatus>["submit"];
};

const icons = { materials: Folder, homework: NotebookPen, chapters: BookOpenText };

function Editor({ course, layout, disabled, submit, close }: Props & { close: () => void }) {
  const original = course?.originalName ?? course?.name ?? "";
  const inherited = course ? folderNames(layout) : kindLabels;
  const initial = folderNames(layout, course?.id);
  const [name, setName] = useState(course?.name ?? "");
  const [dirs, setDirs] = useState(initial);
  const [organize, setOrganize] = useState(false);
  const [busy, setBusy] = useState(false);
  const normalized = (text: string) => text.trim().normalize("NFC");
  const resolved = learningKinds.map(k => normalized(dirs[k]) || inherited[k]);
  const duplicate = new Set(resolved.map(value => value.toLowerCase())).size < learningKinds.length;
  const changed = (course && (normalized(name) || original) !== course.name)
    || learningKinds.some((k, i) => resolved[i] !== initial[k]);
  const save = async () => {
    if (disabled || busy || duplicate || (!changed && !organize)) return;
    const folders: FolderNames = { materials: "", homework: "", chapters: "" };
    for (const k of learningKinds) {
      const value = normalized(dirs[k]);
      if (value !== inherited[k]) folders[k] = value;
    }
    setBusy(true);
    try {
      if (await submit("/layout", {
        ...(course && { courseId: course.id, name: normalized(name) === original ? "" : normalized(name) }),
        folders, organize,
      })) close();
    } finally { setBusy(false); }
  };

  return <Dialog title={course ? "课程与下载目录" : "默认下载目录"} close={() => { if (!busy) close(); }}>
    <Form className="learning-folder-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      {course && <ControlLabel className="learning-dir-field course-alias">
        <span>课程名称</span>
        <Input value={name} placeholder={original} autoComplete="off" maxLength={120} disabled={busy}
          onChange={e => setName(e.target.value)} />
      </ControlLabel>}
      <div className="learning-dir-branches">
        {learningKinds.map(k => {
          const Icon = icons[k];
          return <ControlLabel key={k} className="learning-dir-field">
            <span><Icon size={16} aria-hidden="true" />{kindLabels[k]}</span>
            <Input aria-label={kindLabels[k] + "目录名"} autoComplete="off" value={dirs[k]} placeholder={inherited[k]}
              maxLength={120} disabled={busy} onChange={e => setDirs({ ...dirs, [k]: e.target.value })} />
          </ControlLabel>;
        })}
      </div>
      {duplicate && <span className="learning-dir-error" role="alert">三个子目录不能重名</span>}
      <ControlLabel className="learning-dir-existing">
        <Checkbox checked={organize} disabled={busy} onChange={e => setOrganize(e.target.checked)} />
        同时整理{course ? "这门课" : "全部课程"}已下载的文件
      </ControlLabel>
      <div className="learning-dir-actions">
        <Action className="learning-text-action" disabled={busy} onClick={() => {
          setName(original);
          setDirs(inherited);
        }}><RotateCcw size={14} aria-hidden="true" />恢复默认</Action>
        <Button disabled={!changed && !organize || disabled || duplicate} variant="primary" busy={busy} type="submit">
          {organize ? "保存并整理" : "保存"}
        </Button>
      </div>
    </Form>
  </Dialog>;
}

export function LearningFolders(props: Props) {
  const [open, setOpen] = useState(false);
  const { course, disabled } = props;
  return <>
    {course
      ? <IconButton aria-label={"重命名" + course.name + "及目录"} title="重命名课程及目录"
          className="learning-rename" disabled={disabled} onClick={() => setOpen(true)}><Pencil size={14} /></IconButton>
      : <Action className="learning-text-action learning-default-dirs" disabled={disabled} onClick={() => setOpen(true)}>
          <FolderCog size={16} aria-hidden="true" />目录命名
        </Action>}
    {open && <Editor {...props} close={() => setOpen(false)} />}
  </>;
}
