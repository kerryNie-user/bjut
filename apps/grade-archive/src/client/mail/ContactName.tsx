import { useId, useLayoutEffect, useRef, useState } from "react";
import { PencilLine } from "lucide-react";
import { setMailContactName } from "../api";
import { campusError } from "../components/CampusPanel";
import { Action, Button, ControlLabel, Dialog, Form, Input, useToast } from "../components/ui";
import type { Correspondent } from "./conversations";
import type { Box } from "./draft";

export type Rename = (scope: string, contact: string, name: string) => void;

type Props = { box: Box; person: Correspondent; onRename: Rename };

export function ContactName({ box, person, onRename }: Props) {
  const [open, setOpen] = useState(false);
  if (!person.address || !box.contactBook) return null;
  return <>
    <Action className="chat-rename" onClick={() => setOpen(true)}>
      <PencilLine size={14} aria-hidden="true" />备注
    </Action>
    {open && <EditName person={person} mailbox={box.address} scope={box.contactBook.scope}
      onRename={onRename} close={() => setOpen(false)} />}
  </>;
}

function EditName({ person, mailbox, scope, onRename, close }: {
  person: Correspondent; mailbox: string; scope: string; onRename: Rename; close: () => void;
}) {
  const [name, setName] = useState(person.remark ?? "");
  const [busy, setBusy] = useState(false);
  const { notify } = useToast();
  const form = useId();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  async function save(value: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await setMailContactName(mailbox, scope, person.key, value.trim());
      onRename(scope, person.key, result.name);
      close();
      notify({ kind: "success", message: result.name ? "备注已保存" : "备注已清除" });
    } catch (error) {
      setBusy(false);
      notify({ kind: "error", message: campusError(error, "备注未保存，请重试。") });
    }
  }

  return <Dialog title="联系人备注" close={close} busy={busy} footer={<div className="mail-name-actions">
    {person.remark && <Button disabled={busy} onClick={() => void save("")}>清除备注</Button>}
    <Button disabled={busy} onClick={close}>取消</Button>
    <Button form={form} type="submit" variant="primary" disabled={busy || name.trim() === (person.remark ?? "")}>保存</Button>
  </div>}>
    <Form id={form} className="mail-name-form" onSubmit={event => { event.preventDefault(); void save(name); }}>
      <div>
        {person.name !== person.address && <strong><bdi>{person.name}</bdi></strong>}
        <bdi dir="ltr">{person.address}</bdi>
      </div>
      <ControlLabel>备注名称
        <Input ref={field} value={name} onChange={event => setName(event.currentTarget.value)} maxLength={40}
          disabled={busy} autoComplete="off" placeholder="输入备注名称" />
      </ControlLabel>
      <small>仅在本机的这个邮箱中显示，对方看不到。</small>
    </Form>
  </Dialog>;
}
