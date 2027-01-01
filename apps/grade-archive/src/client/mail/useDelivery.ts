import { useRef, useState } from "react";
import { ApiError, sendMail } from "../api";
import { useToast } from "../components/ui";
import { example } from "../runtime";
import { prepareMail, type Box, type Draft } from "./draft";

type Failure = { message: string; uncertain: boolean };

// Both editors must agree on whether another submission is safe.
export function useDelivery(box: Box) {
  const lock = useRef(false);
  const [sending, setSending] = useState(false);
  const { begin } = useToast();

  async function deliver(draft: Draft, complete: (failure?: Failure, sentId?: string) => void) {
    if (lock.current || draft.uncertain) return;
    lock.current = true;
    setSending(true);
    let submitted = false;
    let sentId: string | undefined;
    const finish = begin("mail-send:" + box.id, example ? "正在保存示例邮件" : "正在发送邮件");
    try {
      const payload = await prepareMail(box, draft);
      submitted = true;
      sentId = (await sendMail(payload)).sentId;
    } catch (cause) {
      const uncertain = submitted && (!(cause instanceof ApiError) ||
        ["MAIL_UNCERTAIN", "INVALID_RESPONSE", "INTERNAL_ERROR"].includes(cause.code) || cause.code.startsWith("HTTP_5"));
      const message = uncertain ? "暂时无法确认是否发出，请先查看已发送"
        : cause instanceof Error ? cause.message : "未能发送，请检查后重试";
      finish({ kind: "error", message });
      complete({ message, uncertain });
      return;
    } finally {
      lock.current = false;
      setSending(false);
    }
    finish(example ? "示例邮件已保存" : "邮件已发送");
    complete(undefined, sentId);
  }
  return { sending, deliver };
}
