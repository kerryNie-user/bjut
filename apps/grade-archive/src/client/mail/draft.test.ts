import { expect, it } from "vitest";
import { checkFiles, emptyDraft, fromMessage, prepareMail } from "./draft";

const box = { address: "mine@test.invalid", id: "a", unread: 0 };
const message = {
  id: "msg", subject: "Re: 讨论", from: "老师 <a@test.invalid>", receivedAt: "2026-12-31T00:00:00Z", unread: false,
  to: ["MINE@test.invalid", '"A, B" <b@test.invalid>'], cc: ["c@test.invalid; B@test.invalid"],
};
const body = { text: "段落\n第二行", replyTo: ['"X <spoof@test.invalid>" <answer@test.invalid>'] };

it("使用回复地址，全体回复去除本人和重复地址，转发不继承原收件人或关联标识", () => {
  const one = fromMessage("回复", box.address, message, body);
  expect(one).toMatchObject({ to: "answer@test.invalid", cc: "", bcc: "", replyToId: "msg", subject: "Re: 讨论" });
  expect(one.text).toBe("");
  expect(one.history).toEqual([{ attribution: "2026年12月31日 08:00，老师 <a@test.invalid> 写道：", text: "段落\n第二行" }]);
  expect(fromMessage("全部回复", box.address, message, body)).toMatchObject({
    to: "answer@test.invalid", cc: "b@test.invalid, c@test.invalid", bcc: "",
  });
  const forward = fromMessage("转发正文", box.address, message, body);
  expect(forward).toMatchObject({ to: "", cc: "", bcc: "", subject: "Fwd: Re: 讨论" });
  expect(forward).not.toHaveProperty("replyToId");
  expect(fromMessage("回复", box.address, message, { text: "正文" }).to).toBe("a@test.invalid");
  expect(fromMessage("回复", box.address, message, { text: "", replyTo: ["a@test.invalid\nBcc: x@test.invalid"] }).to).toBe("");
  expect(fromMessage("回复", box.address, { ...message, from: "只有姓名" }, { text: "" }).to).toBe("");
});

it("解析中英文分隔符和附件，只有明确选择的地址进入发信请求", async () => {
  const draft = { ...emptyDraft(), to: "one@test.invalid，two@test.invalid；three@test.invalid four@test.invalid",
    text: "正文", subject: "  主题  ", bcc: "copy@test.invalid", files: [new File(["abc"], "正文.txt")] };
  const mail = await prepareMail(box, draft);
  expect(mail).toMatchObject({
    sender: box.address, mailboxId: box.id, requestId: expect.stringMatching(/^[\da-f]{32}$/),
    to: ["one@test.invalid", "two@test.invalid", "three@test.invalid", "four@test.invalid"],
    cc: [], bcc: ["copy@test.invalid"], subject: "主题", text: "正文", attachments: [{ name: "正文.txt", data: "YWJj" }],
  });
  expect(mail).not.toHaveProperty("replyToId");
  expect((await prepareMail(box, draft)).requestId).not.toBe(mail.requestId);
  for (const to of ["", "invalid", "abc@-test.invalid", "copy@test.invalid", "foo@a..test", "a@test.invalid; b@x"]) {
    await expect(prepareMail(box, { ...draft, to })).rejects.toThrow();
  }
  expect(() => checkFiles([new File([], "空")])).toThrow();
  expect(() => checkFiles(Array(11).fill(draft.files[0]))).toThrow();
  expect(() => checkFiles([{ size: 10 * 1024 * 1024 + 1 } as File])).toThrow();
});
