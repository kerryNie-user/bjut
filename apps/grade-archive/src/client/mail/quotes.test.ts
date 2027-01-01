import { expect, it } from "vitest";
import fixture from "../../../tests/fixtures/reply-history.json";
import { fromMessage, prepareMail } from "./draft";
import { author, displaySubject, quotedHistory, quotedPlainText, replyHistory, replySubject, splitQuote } from "./quotes";

const box = { id: "box", address: "student@example.invalid", unread: 0 };
const { header, source, subject, reply, history } = fixture;

it("回复请求的正文和三层历史与 SDK 投递样本一致，关闭随信发送后无历史内容", async () => {
  const draft = fromMessage("回复", box.address, header, source);
  expect(draft).toMatchObject({ to: "teacher@example.invalid", text: "", includeHistory: true, history, subject });
  await expect(prepareMail(box, draft)).rejects.toThrow("请填写正文");
  const request = await prepareMail(box, { ...draft, text: reply });
  expect(request).toMatchObject({ replyToId: header.id, subject, text: reply, history });
  expect(request).not.toHaveProperty("html");
  const without = await prepareMail(box, { ...draft, text: reply, includeHistory: false });
  expect(without).not.toHaveProperty("history");
  expect(JSON.stringify(without)).not.toMatch(/下周交|何时提交|请完成练习/);
  expect(fromMessage("回复", box.address, header, source, false)).not.toHaveProperty("history");
  expect(fromMessage("回复", box.address, header, { text: "" })).not.toHaveProperty("history");
});

it("逐次回复只新增一层，回读时保留各自的作者和内容", () => {
  let previous = history;
  for (let i = 1; i <= 6; i++) {
    const text = "收到 " + i + " 😃";
    const sent = quotedPlainText(text, previous);
    const split = splitQuote(sent);
    expect(split.text).toBe(text);
    expect(quotedHistory(split.quote)).toEqual(previous);
    const next = replyHistory("student@example.invalid", header.receivedAt, sent);
    expect(next.slice(1)).toEqual(previous);
    expect(next.filter(item => item.text.includes("请完成练习"))).toHaveLength(1);
    previous = next;
  }
});

it("老式大于号、多层嵌套、邮件客户端生成的写道行可再次分层，不误删比较符", () => {
  const original = '> "teacher@example.invalid" <teacher@example.invalid>\n> 请照常提交。\n>\n> teacher@example.invalid\n>\n>> 老师好';
  const parts = quotedHistory(original);
  expect(parts).toEqual([
    { attribution: "teacher@example.invalid 写道：", text: "请照常提交。" },
    { attribution: "原始邮件", text: "老师好" },
  ]);
  expect(quotedHistory(splitQuote(quotedPlainText(reply, parts)).quote)).toEqual(parts);
  const mixed = '2026年12月3日 10:20，"t@example.invalid" <t@example.invalid> 写道：\n> 上限\n> > 30';
  expect(quotedHistory(mixed)).toEqual([{ attribution: "2026年12月3日 10:20，t@example.invalid 写道：", text: "上限\n> 30" }]);
  expect(quotedHistory("On Tue, Dec 1, 2026, A wrote:\n> X\n> Y")[0]?.text).toBe("X\nY");
});

it("统一开头重复的回复前缀，保留真实姓名、正文内文字和单个原始前缀", () => {
  expect(author(header.from)).toBe("teacher@example.invalid");
  expect(author('\"姓名\" <teacher@example.invalid>')).toBe("姓名 <teacher@example.invalid>");
  for (const value of [header.subject, "RE:Re:作业安排", "答复：回覆(3)：作业安排", "回复: RE: 回复：作业安排"]) {
    expect(replySubject(value)).toBe(subject);
    expect(displaySubject(value)).toBe(subject);
  }
  expect(replySubject("回复：报告")).toBe("回复：报告");
  expect(replySubject("Re: Fwd: 主题内的 Re: 术语")).toBe("Re: Fwd: 主题内的 Re: 术语");
  expect(replySubject("Reminder: 会议")).toBe("Re: Reminder: 会议");
});

it("限制深度时保留最早内容，超长引用可以取消随信发送", async () => {
  const text = quotedPlainText("最近来信", Array.from({ length: 48 }, (_, i) =>
    ({ attribution: history[0]!.attribution, text: "第" + i + "层" })));
  const draft = fromMessage("回复", box.address, header, { text });
  expect(draft.history).toHaveLength(32);
  expect(draft.history?.at(-1)?.text).toContain("第47层");
  const huge = { ...draft, text: "新内容", history: [{ attribution: "老师", text: "文".repeat(200_000) }] };
  await expect(prepareMail(box, huge)).rejects.toThrow("历史引用过长");
  expect(await prepareMail(box, { ...huge, includeHistory: false })).not.toHaveProperty("history");
});
