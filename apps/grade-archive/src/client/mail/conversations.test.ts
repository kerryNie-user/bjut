import { expect, it } from "vitest";
import { appendMailPage, refreshMailPage, type Inbox } from "../../domain/campus";
import { conversations, quickReply, sentCopy, topicTitle } from "./conversations";
import { splitQuote, withoutSenderSignature } from "./quotes";
import { prepareMail, type Box, type Header } from "./draft";

function letter(id: string, patch: Partial<Header> = {}): Header {
  return { id, receivedAt: "2026-12-01T00:00:0" + id + "Z", from: "张老师 <teacher@test.invalid>",
    subject: "课程报告", unread: true, ...patch };
}
const folder = (...messages: Header[]): Inbox => ({ messages, total: messages.length });
const box = (...messages: Header[]): Box => ({
  id: "a", address: "me@test.invalid", unread: messages.length, inbox: folder(...messages),
});

it("按地址隔开同名联系人，双向按主题聚合，联系人和主题倒序、气泡正序", () => {
  const mail = box(letter("1"), letter("3", { subject: "回复：Re[2]:  课程报告", from: "TEACHER@test.invalid" }),
    letter("4", { subject: "考试安排", unread: false }), letter("5", { from: "张老师 <another@test.invalid>" }));
  const out = letter("1", { receivedAt: letter("6").receivedAt, to: ["teacher@test.invalid"], subject: "RE:课程报告" });
  const people = conversations(mail, [out, out]);
  expect(people.map(p => p.key)).toEqual(["teacher@test.invalid", "another@test.invalid"]);
  const teacher = people[0]!;
  expect(teacher.name).toBe("张老师");
  expect(teacher.unread).toBe(2);
  expect(teacher.topics.map(t => [t.title, t.unread])).toEqual([["课程报告", 2], ["考试安排", 0]]);
  expect(teacher.topics[0]!.letters.map(m => m.key)).toEqual(["in:1", "in:3", "out:1"]);
  expect(people[1]!.topics[0]!.letters).toHaveLength(1);
  expect(conversations({ ...mail, id: "b" }, [out])[0]!.topics[0]!.key).not.toBe(teacher.topics[0]!.key);
  expect(mail.inbox!.messages.map(m => m.id)).toEqual(["1", "3", "4", "5"]);
});

it("只去掉回复前缀，保留转发、正常标题和内嵌回复", () => {
  expect(topicTitle(" 回覆：答复 : RE: 会议 Re: 周四 ")).toBe("会议 Re: 周四");
  expect(topicTitle("Re: Fwd: 周四")).toBe("Fwd: 周四");
  expect(topicTitle("转发：周四")).toBe("转发：周四");
  expect(topicTitle("Reminder: 周四")).toBe("Reminder: 周四");
  expect(topicTitle("回复： ")).toBe("（无主题）");
  const quoted = "谢谢\n\n> 张老师\n> 上次的内容";
  expect(splitQuote(quoted)).toEqual({ text: "谢谢", quote: "> 张老师\n> 上次的内容" });
  for (const text of ["> 原文\n> 原文", "第一段\n> 问题\n第二段", "说明\n> 30", "正常正文\n"]) {
    expect(splitQuote(text)).toEqual({ text, quote: "" });
  }
});

it("会话把完整的中文回信头和原文一起收起，保留这次回复和署名", () => {
  const reply = "下周可以提交。\n\nteacher@example.invalid";
  const original = "发件人：  学生\n发送时间： 2026-12-18 19:36\n收件人： 老师\n主题： 作业安排\n老师好，请问何时提交？";
  expect(splitQuote(reply + "\n\n" + original)).toEqual({ text: reply, quote: original });
  const thread = original + "\n\n> 更早的一封\n> 更早的内容";
  expect(splitQuote(reply + "\n" + thread)).toEqual({ text: reply, quote: thread });
});

it("兼容带抄送的回信头、表格空行和分隔线，展开时仍能看到原格式", () => {
  const original = "-----Original Message-----\r\nFrom: Student\r\nSent: Friday, December 18, 2026 7:36 PM\r\n" +
    "To: Teacher\r\nCc: Class\r\nSubject: Schedule\r\nWhen is it due?";
  expect(splitQuote("Next week.\r\n\r\n" + original)).toEqual({ text: "Next week.", quote: original });
  const table = "发件人:\t学生\n\n\u200b发送时间:\u00a02026年12月18日 19:36\n\n收件人: 老师\n抄送：助教\n主 题: 作业\n原来的问题";
  expect(splitQuote("已收到\n" + table)).toEqual({ text: "已收到", quote: table });
});

it("残缺邮件头、填表示例和没有新回复的邮件不隐藏", () => {
  const fields = "发件人：学生\n发送时间：2026-12-18 19:36\n收件人：老师\n主题：作业";
  for (const text of [fields + "\n正文", "\n\n" + fields + "\n正文", "请核对\n" + fields,
    "收到\n" + fields.replace("收件人：老师\n", "") + "\n补充要求",
    "说明\n" + fields.replace("2026-12-18 19:36", "自行填写") + "\n提交前请检查",
    "请注明以下信息\n发件人：姓名\n主题：日期\n收到后会确认。"]) {
    expect(splitQuote(text)).toEqual({ text, quote: "" });
  }
});

it("署名必须在正文之后独占最后一行，并与唯一的发件地址一致", () => {
  const address = "one@example.invalid";
  const from = "老师 <" + address + ">";
  expect(withoutSenderSignature("已收到。\r\n\r\n" + address + " \n", from)).toBe("已收到。");
  expect(withoutSenderSignature("收到\n" + address, address)).toBe("收到");
  for (const text of [address, "\n" + address, "联系人：" + address, address + "\n请确认。",
    "已收到。\nother@example.invalid", "已收到。\n" + address + " 备用"]) {
    expect(withoutSenderSignature(text, from)).toBe(text);
  }
  const note = "联系方式\n" + address;
  expect(withoutSenderSignature(note, "只有名字")).toBe(note);
  expect(withoutSenderSignature(note, from + ", two@example.invalid")).toBe(note);
});

it("只把直接收件人用作已发送联系人，排除自己、抄送与显示名中伪装的地址", async () => {
  const mail = box();
  const sent = letter("2", { to: ['"A, name@test.invalid" <one@test.invalid>', "ONE@test.invalid; two@test.invalid",
    "me@test.invalid"], cc: ["cc@test.invalid"] });
  const people = conversations(mail, [sent]);
  expect(people.map(p => p.key)).toEqual(["one@test.invalid", "two@test.invalid"]);
  const person = people[1]!;
  const draft = quickReply(mail, person, person.topics[0]!)!;
  expect(draft).toMatchObject({ to: "two@test.invalid", cc: "", bcc: "", subject: "课程报告" });
  expect(await prepareMail(mail, { ...draft, text: "继续" })).not.toHaveProperty("replyToId");
  const unknown = conversations(mail, [letter("3")])[0]!;
  expect(quickReply(mail, unknown, unknown.topics[0]!)!.to).toBe("");
});

it("只回复最后一封来信的实际地址，保留旧邮件位置，按精确的回执 ID 关联已发送副本", async () => {
  const mail = box(letter("1"), letter("2", { replyTo: ["old@test.invalid"], pageStart: 20 }));
  const person = conversations(mail, [])[0]!;
  const topic = person.topics[0]!;
  expect(quickReply(mail, person, topic)).toBeUndefined();
  const reply = quickReply(mail, person, topic, { text: "很长的引用", replyTo: ["answer@test.invalid"] })!;
  expect(reply).toMatchObject({ to: "answer@test.invalid", replyToId: "2", replyStart: 20, cc: "", text: "" });
  reply.text = "收到";
  expect(await prepareMail(mail, reply)).toMatchObject({ to: ["answer@test.invalid"], replyStart: 20, text: "收到" });
  const copy = sentCopy("3", mail, person, reply);
  const copies = new Map([["3", copy]]);
  expect(conversations(mail, [], copies)[0]!.topics[0]!.letters.at(-1)!.copy?.body.text).toBe("收到");
  const synced = conversations(mail, [copy.header, { ...copy.header, id: "4" }], copies);
  expect(synced).toHaveLength(2);
  expect(synced.find(p => p.key === person.key)!.topics[0]!.letters.map(m => m.key)).toEqual(["in:1", "in:2", "out:3"]);
  expect(synced.find(p => p.key === "answer@test.invalid")!.topics[0]!.letters[0]!.key).toBe("out:4");
});

it("只有名称时不猜收件人，没有邮箱的两封未知来信不混在一起", () => {
  const mail = box(letter("1", { from: "未知发件人" }), letter("2", { from: "未知发件人" }),
    letter("3", { from: "通知服务", replyTo: ["service@test.invalid"] }), letter("4", { from: "只有名字" }));
  const people = conversations(mail, []);
  expect(people).toHaveLength(4);
  expect(people[1]).toMatchObject({ name: "通知服务", address: "service@test.invalid" });
  const first = people[0]!;
  expect(quickReply(mail, first, first.topics[0]!, { text: "通知" })?.to).toBe("");
});

it("历史页去重并防止迟到响应覆盖新索引，已发送新增后更新旧信位置", () => {
  const first = { total: 4, messages: [letter("4"), letter("3")] };
  const next = appendMailPage(first, folder(letter("3"), letter("2"), letter("1")), 2);
  expect(next.messages.map(m => [m.id, m.pageStart])).toEqual([["4", undefined], ["3", undefined], ["2", 2], ["1", 2]]);
  expect(appendMailPage(next, folder(letter("5")), 2)).toBe(next);
  const old = { ...next, total: 4 };
  const refreshed = refreshMailPage(old, { total: 5, messages: [letter("5"), letter("4")] });
  expect(refreshed.messages.map(m => m.pageStart)).toEqual([undefined, undefined, 2, 2, 4]);
  expect(refreshed.messages.map(m => m.id)).toEqual(["5", "4", "3", "2", "1"]);
  const replaced = { total: 4, messages: [letter("7"), letter("6")] };
  expect(refreshMailPage(old, replaced)).toBe(replaced);
});


it("新邮件发给别人或来自历史页时保留本地回显，同一主题两次发送只同步一封时仍显示两封", () => {
  const mail = box(letter("1"));
  const person = conversations(mail, [])[0]!;
  const draft = quickReply(mail, person, person.topics[0]!, { text: "来信" })!;
  draft.text = "一样的内容";
  const a = sentCopy("receipt1", mail, person, draft);
  const b = sentCopy("receipt2", mail, person, draft);
  const copies = new Map([["receipt1", a], ["receipt2", b]]);
  const stored = { ...a.header, id: "remote1" };
  const keys = (...sent: Header[]) => conversations(mail, sent, copies)
    .find(p => p.key === person.key)!.topics.find(t => t.title === "课程报告")!.letters
    .filter(row => row.sent).map(row => row.key).sort();
  const twoPending = ["out:receipt1", "out:receipt2"];
  expect(keys({ ...stored, to: ["someone@test.invalid"] })).toEqual(twoPending);
  expect(keys({ ...stored, subject: "另一个主题" })).toEqual(twoPending);
  expect(keys({ ...stored, pageStart: 20 })).toHaveLength(3);
  expect(keys(stored)).toEqual(["out:receipt2", "out:remote1"]);
  expect(keys(stored, { ...stored, id: "remote2" })).toEqual(["out:remote1", "out:remote2"]);
  expect(keys(a.header)).toEqual(twoPending);
});
