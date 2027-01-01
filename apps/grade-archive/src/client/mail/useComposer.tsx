import { useState } from "react";
import { Dialog, Button } from "../components/ui";
import { ComposeMail } from "./ComposeMail";
import { emptyDraft, type Draft, type Box } from "./draft";

type Sheet = { box: Box; draft: Draft; replace?: Draft };

// Drafts and files live only while this user's mailbox page is mounted.
export function useComposer() {
  const [active, setActive] = useState<Sheet | null>(null);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [review, setReview] = useState(new Map<string, number>());
  const [revision, setRevision] = useState(new Map<string, number>());

  function write(box: Box, original?: Draft) {
    const saved = drafts.get(box.id);
    setActive(saved && original
      ? { box, draft: saved, replace: original }
      : { box, draft: original ?? saved ?? emptyDraft() });
  }
  function dismiss(draft: Draft | null) {
    if (!active) return;
    const id = active.box.id;
    setDrafts(previous => {
      const next = new Map(previous);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
    setActive(null);
  }
  function sent() {
    if (active) {
      const id = active.box.id;
      setRevision(previous => new Map(previous).set(id, (previous.get(id) ?? 0) + 1));
    }
    dismiss(null);
  }
  function showSent(draft: Draft) {
    if (!active) return;
    const id = active.box.id;
    setReview(previous => new Map(previous).set(id, (previous.get(id) ?? 0) + 1));
    dismiss(draft);
  }
  const sheet = active && (active.replace ?
    <Dialog title="有一封未写完的邮件" close={() => setActive(null)}>
      <div className="compose-actions">
        <Button className="compose-delete" onClick={() => setActive({ box: active.box, draft: active.replace! })}>
          丢弃并{active.replace.mode}
        </Button>
        <Button variant="primary" onClick={() => setActive({ box: active.box, draft: active.draft })}>继续写信</Button>
      </div>
    </Dialog> :
    <ComposeMail box={active.box} initial={active.draft} dismiss={dismiss} sent={sent} showSent={showSent} />);
  return { write, drafts, sheet, revision, review };
}
