import { useEffect, useRef, useState } from "react";
import { Download, FileText, LoaderCircle } from "lucide-react";
import type { MailMessage } from "../../domain/campus";
import { getMailAttachment } from "../api";
import { campusError } from "../components/CampusPanel";
import { Action, saveBlob } from "../components/ui";
import type { Box, Header } from "./draft";
import "./attachments.css";

type FileInfo = NonNullable<MailMessage["attachments"]>[number];
type Props = { box: Box; message: Header; outgoing: boolean };

function fileSize(size: number) {
  if (size < 1024) return size + " B";
  return size < 1024 * 1024 ? (size / 1024).toFixed(1) + " KiB" : (size / 1024 / 1024).toFixed(1) + " MiB";
}

function FileRow({ file, box, message, outgoing }: Props & { file: FileInfo }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const scope = box.contactBook?.scope;
  const tooLarge = (file.size ?? 0) > 32 * 1024 * 1024;

  useEffect(() => () => pending.current?.abort(), []);

  async function download() {
    if (pending.current || !scope) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const blob = await getMailAttachment({
        mailboxId: box.id, messageId: message.id, attachmentId: file.id, scope,
        ...(outgoing && { folder: "sent" as const }), ...(message.pageStart && { start: message.pageStart }),
      }, controller.signal);
      if (!controller.signal.aborted) saveBlob(blob, file.name);
    } catch (cause) {
      if (!controller.signal.aborted) setError(campusError(cause, "附件下载失败，请重试。"));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="mail-file">
    <Action className="mail-download" onClick={() => void download()} disabled={busy || !scope || tooLarge}
      aria-label={"下载附件 " + file.name} aria-busy={busy}>
      <FileText aria-hidden="true" size={18} />
      <span>
        <bdi dir="auto">{file.name}</bdi>
        <small>{file.size !== undefined && fileSize(file.size) + " · "}
          {!scope || tooLarge ? "请在完整邮箱下载" : busy ? "正在下载…" : error ? "重新下载" : "下载"}</small>
      </span>
      {busy ? <LoaderCircle size={16} aria-hidden="true" className="spin" /> : <Download size={16} aria-hidden="true" />}
    </Action>
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function Attachments({ body, ...props }: Props & { body: MailMessage }) {
  const files = body.attachments ?? [];
  const missing = (body.attachmentCount ?? 0) - files.length;
  if (!files.length && missing <= 0) return null;
  return <div className="mail-files" role="group" aria-label="附件">
    {files.map(file => <FileRow key={JSON.stringify([props.box.contactBook?.scope, props.message.id, file.id])}
      file={file} {...props} />)}
    {missing > 0 && <small>{missing} 个附件需在完整邮箱中查看</small>}
  </div>;
}
