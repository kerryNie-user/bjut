import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Paperclip, Send, Trash2, X } from "lucide-react";
import { ApiError, sendMail } from "../api";
import { Button, ControlLabel, Dialog, FileInput, IconButton, Input, TextArea, useToast } from "../components/ui";
import { example } from "../runtime";
import { checkFiles, prepareMail, type Box, type Draft } from "./draft";
import "./compose.css";

type Props = {
  box: Box;
  initial: Draft;
  dismiss: (draft: Draft | null) => void;
  sent: () => void;
  showSent: (draft: Draft) => void;
};

function hasContent(d: Draft) {
  return !!(d.to || d.cc || d.bcc || d.subject || d.text || d.files.length || d.uncertain);
}

export function ComposeMail({ box, initial, dismiss, sent, showSent }: Props) {
  const [draft, setDraft] = useState(initial);
  const [copies, setCopies] = useState(!!(initial.cc || initial.bcc));
  const hasCopies = !!(draft.cc || draft.bcc);
  const [sending, setSending] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const { begin, notify } = useToast();

  const recipient = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (window.matchMedia?.("(pointer: coarse)").matches) return;
    if (!initial.to) recipient.current?.focus({ preventScroll: true });
    else if (initial.replyToId) {
      text.current?.focus({ preventScroll: true });
      text.current?.setSelectionRange(0, 0);
    }
  }, [initial]);

  function change(patch: Partial<Draft>) {
    setDraft(old => ({ ...old, ...patch }));
    setDiscard(false);
    setError("");
  }
  function close() {
    if (!lock.current) dismiss(hasContent(draft) ? draft : null);
  }
  function addFiles(files: File[]) {
    try {
      const next = [...draft.files, ...files];
      checkFiles(next);
      change({ files: next });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "请重新选择附件";
      setError(message);
      notify({ kind: "error", message });
    }
  }
  async function send() {
    if (lock.current || draft.uncertain) return;
    lock.current = true;
    setSending(true);
    setError("");
    let submitted = false;
    const finish = begin("mail-send:" + box.id, example ? "正在保存示例邮件" : "正在发送邮件");
    try {
      const payload = await prepareMail(box, draft);
      submitted = true;
      await sendMail(payload);
    } catch (cause) {
      const unknown = submitted && (!(cause instanceof ApiError) ||
        ["MAIL_UNCERTAIN", "INVALID_RESPONSE", "INTERNAL_ERROR"].includes(cause.code) || cause.code.startsWith("HTTP_5"));
      const message = unknown ? "暂时无法确认是否发出，请先查看已发送"
        : cause instanceof Error ? cause.message : "未能发送，请检查后重试";
      if (unknown) change({ uncertain: true });
      else setError(message);
      finish({ kind: "error", message });
      lock.current = false;
      setSending(false);
      return;
    }
    finish(example ? "示例邮件已保存" : "邮件已发送");
    sent();
  }

  function address(field: "to" | "cc" | "bcc", label: string) {
    return <ControlLabel className="compose-line">
      <span>{label}</span>
      <Input ref={field === "to" ? recipient : null} aria-label={label} autoComplete="off" spellCheck={false} inputMode="email" autoCapitalize="none"
        disabled={sending} value={draft[field]} onChange={e => change({ [field]: e.currentTarget.value })} />
    </ControlLabel>;
  }
  const footer = <>
    {(error || draft.uncertain) && <div className="compose-error" role="alert">
      {draft.uncertain ? <><span>发送结果未知</span><Button onClick={() => showSent(draft)}>查看已发送</Button></> : error}
    </div>}
    <div className="compose-actions">
      {discard ? <>
        <span>丢弃这封草稿？</span>
        <Button onClick={() => setDiscard(false)}>继续写</Button>
        <Button className="compose-delete" onClick={() => dismiss(null)}>确认丢弃</Button>
      </> : <>
        <Button onClick={() => picker.current?.click()} disabled={sending}>
          <Paperclip size={16} aria-hidden="true" />附件{draft.files.length ? " " + draft.files.length : ""}
        </Button>
        <IconButton disabled={sending} aria-label="丢弃草稿" title="丢弃草稿"
          onClick={() => hasContent(draft) ? setDiscard(true) : dismiss(null)}>
          <Trash2 size={16} aria-hidden="true" />
        </IconButton>
        {draft.uncertain ?
          <Button onClick={() => change({ uncertain: false })}>已确认未发出</Button> :
          <Button variant="primary" onClick={() => void send()} disabled={sending} aria-busy={sending}>
            {sending ? <LoaderCircle size={16} aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
            {sending ? "发送中" : "发送"}
          </Button>}
      </>}
    </div>
  </>;
  return <Dialog wide title={draft.mode} close={close} busy={sending} footer={footer}>
    <div className="compose-mail">
      <div className="compose-from">
        <span>{box.address}</span>
        <Button aria-expanded={copies} onClick={() => setCopies(!copies)} disabled={sending || hasCopies}
          title={hasCopies ? "清空抄送和密送地址后可收起" : undefined}>
          抄送 / 密送 <ChevronDown size={14} aria-hidden="true" />
        </Button>
      </div>
      {address("to", "收件人")}
      {copies && <>{address("cc", "抄送")}{address("bcc", "密送")}</>}
      <ControlLabel className="compose-line">
        <span>主题</span>
        <Input aria-label="主题" autoComplete="off" value={draft.subject} disabled={sending}
          onChange={e => change({ subject: e.currentTarget.value })} />
      </ControlLabel>
      <TextArea ref={text} aria-label="正文" placeholder="写点什么…" value={draft.text} disabled={sending} autoComplete="off"
        onChange={e => change({ text: e.currentTarget.value })} />
      <FileInput hidden multiple ref={picker} aria-label="选择附件" disabled={sending} onChange={e => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = "";
        if (files.length) addFiles(files);
      }} />
      {draft.files.length > 0 && <ul className="compose-files">{draft.files.map((file, index) =>
        <li key={index}>
          <span>{file.name}</span><small>{Math.ceil(file.size / 1024)} KB</small>
          <IconButton aria-label={"移除 " + file.name} disabled={sending}
            onClick={() => change({ files: draft.files.filter((_, i) => i !== index) })}>
            <X size={15} aria-hidden="true" />
          </IconButton>
        </li>)}</ul>}
    </div>
  </Dialog>;
}
