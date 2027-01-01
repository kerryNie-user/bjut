import { StrictMode } from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithToast as render } from "../test-render";
import { ApiError, getMailHistory, getMailMessage, getMailOverview, getSentMail, sendMail, setMailContactName, snapshots } from "../api";
import { MailPage } from "../pages/MailPage";
import { clearPageCache } from "../page-cache";

vi.mock("../api", async importOriginal => ({
  ...await importOriginal<typeof import("../api")>(),
  getMailOverview: vi.fn(), getMailHistory: vi.fn(), getMailMessage: vi.fn(), getSentMail: vi.fn(), sendMail: vi.fn(),
  setMailContactName: vi.fn(),
}));

const from = "张老师 <zhang@test.invalid>";
const address = "me@test.invalid";
const checkedAt = "2026-12-24T00:00:00Z";
const first = { id: "a", from, subject: "报告", receivedAt: "2026-12-23T00:00:00Z", unread: true,
  replyTo: ["old@test.invalid"], summary: "摘要一" };
const latest = { ...first, id: "b", subject: "回复：报告", receivedAt: checkedAt, summary: "摘要二" };
const other = { ...first, id: "c", subject: "考试安排", receivedAt: "2026-12-24T01:00:00Z" };
const sent = { ...first, from: address, to: ["zhang@test.invalid"], subject: "Re: 报告",
  receivedAt: "2026-12-23T02:00:00Z", unread: false };
const box = { id: "box", address, unread: 3, inbox: { messages: [other, latest, first], total: 3 } };
const overview = { checkedAt, unread: 3, mailboxes: [box] };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const input = () => screen.getByRole("textbox", { name: "会话正文" });
const type = (value: string) => fireEvent.change(input(), { target: { value } });
async function open() {
  render(<StrictMode><MailPage /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "会话" }));
  await waitFor(() => expect(getSentMail).toHaveBeenCalledOnce());
}
async function enter(name: RegExp) {
  click(name);
  await waitFor(() => expect(input()).toBeEnabled());
}
beforeEach(() => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  vi.mocked(getSentMail).mockResolvedValue({ total: 1, messages: [sent] });
  vi.mocked(getMailMessage).mockImplementation(async (_box, id, folder) => folder ? { text: "发出的内容" } :
    { text: "收到的内容" + id, readSynced: true, replyTo: ["reply@test.invalid"], cc: ["group@test.invalid"] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("选择联系人和主题列表不读正文，进入主题只同步该主题，收发同号也不串信", async () => {
  await open();
  click(/^张老师/);
  expect(button(/^报告/)).toHaveTextContent("3 封");
  expect(getMailMessage).not.toHaveBeenCalled();
  await enter(/^报告/);
  const history = screen.getByRole("list", { name: "往来邮件" });
  await within(history).findByText("收到的内容a");
  expect(within(history).getAllByRole("article").map(a => a.querySelector(".message-text")?.textContent))
    .toEqual(["收到的内容a", "发出的内容", "收到的内容b"]);
  expect(getMailMessage).toHaveBeenCalledTimes(3);
  expect(getMailMessage).toHaveBeenCalledWith("box", "a", "sent");
  expect(getMailMessage).not.toHaveBeenCalledWith("box", "c");
  expect(button(/^张老师/)).toHaveAccessibleName(/1 封未读/);
  expect(document.querySelector(".campus-summary, .campus-heading, .campus-actions")).toBeNull();
  expect(button("刷新邮箱")).toBeVisible();
  click("邮件");
  expect(document.querySelector(".campus-metric strong")).toHaveTextContent("1封");
  click("未读");
  expect(button(/考试安排/)).toBeVisible();
  expect(screen.queryByText("回复：报告")).toBeNull();
});

it("草稿随主题和模式切换保留，单独回复真实 Reply-To，按钮连点只提交一次", async () => {
  let done!: (value: { sent: true; sentId: string }) => void;
  vi.mocked(sendMail).mockReturnValue(new Promise(resolve => { done = resolve; }));
  await open();
  await enter(/^报告/);
  type("单独的草稿");
  click("全部主题");
  expect(button(/^报告/)).toHaveTextContent("草稿");
  expect(button(/^报告/)).toHaveFocus();
  await enter(/^考试安排/);
  expect(input()).toHaveValue("");
  type("另一份草稿");
  click("邮件");
  click("会话");
  expect(input()).toHaveValue("另一份草稿");
  click("全部主题");
  await enter(/^报告/);
  expect(input()).toHaveValue("单独的草稿");
  expect(document.querySelector(".chat-route")).toHaveTextContent("仅回复 reply@test.invalid");
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(sendMail).not.toHaveBeenCalled();
  const submit = button("发送");
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(sendMail).toHaveBeenCalledOnce());
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    mailboxId: "box", sender: address, replyToId: "b", text: "单独的草稿", subject: "回复：报告",
    to: ["reply@test.invalid"], cc: [], bcc: [], attachments: [],
  }));
  expect(input()).toBeDisabled();
  await act(async () => done({ sent: true, sentId: "receipt" }));
  expect(input()).toHaveValue("");
  expect(screen.getAllByText("单独的草稿")).toHaveLength(1);
  expect(getSentMail).toHaveBeenCalledTimes(3);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/草稿|摘要一|收到的内容|group@test|reply@test|receipt/);
});

it("每封来信旁可直接指定回复，切换和取消保留文字，回复旧信沿用那封信的地址和编号", async () => {
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder ? { text: "自己发出的邮件" } : {
    text: "内容" + id + "\n\n> 引用行1\n> 引用行2", replyTo: [id + "@reply.invalid"], cc: ["other@test.invalid"],
  });
  vi.mocked(sendMail).mockResolvedValue({ sent: true, sentId: "local" });
  await open();
  await enter(/^报告/);
  const history = screen.getByRole("list", { name: "往来邮件" });
  const replies = () => within(history).getAllByRole("button", { name: "回复" });
  await within(history).findByText("内容a");
  expect(replies()).toHaveLength(2);
  expect(history.querySelector(".is-mine .chat-reply")).toBeNull();
  type("回复旧信");
  fireEvent.click(replies()[0]!);
  expect(input()).toHaveFocus();
  expect(input()).toHaveValue("回复旧信");
  expect(replies()[0]).toHaveAttribute("aria-pressed", "true");
  expect(document.querySelector(".chat-selected-reply")).toHaveTextContent("回复「内容a」");
  expect(document.querySelector(".chat-route")).toHaveTextContent("仅回复 a@reply.invalid");
  click("取消指定回复");
  expect(document.querySelector(".chat-route")).toHaveTextContent("仅回复 b@reply.invalid");
  expect(input()).toHaveValue("回复旧信");
  fireEvent.click(replies()[0]!);
  type("");
  expect(replies()[0]).toHaveAttribute("aria-pressed", "true");
  type("指定回复");
  click("邮件");
  click("会话");
  await waitFor(() => expect(input()).toBeEnabled());
  expect(replies()[0]).toHaveAttribute("aria-pressed", "true");
  expect(sendMail).not.toHaveBeenCalled();
  click("发送");
  await waitFor(() => expect(input()).toHaveValue(""));
  const payload = vi.mocked(sendMail).mock.calls[0]![0];
  expect(payload).toMatchObject({ replyToId: "a", to: ["a@reply.invalid"], text: "指定回复", cc: [], bcc: [] });
  expect(payload).not.toHaveProperty("selectedReply");
  expect(document.querySelector(".chat-selected-reply")).toBeNull();
  expect(document.querySelector(".chat-route")).toHaveTextContent("仅回复 b@reply.invalid");
});

it("刷新有新信时保留指定目标，选中的来信移出列表时禁止把原草稿误发到其他地址", async () => {
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder ? { text: "我发出的回复" } :
    { text: "信件 " + id, replyTo: [id + "@reply.invalid"] });
  await open();
  await enter(/^报告/);
  await screen.findByText("信件 a");
  fireEvent.click(screen.getAllByRole("button", { name: "回复" })[0]!);
  type("只给第一封");
  const newer = { ...latest, id: "fresh", receivedAt: "2026-12-26T00:00:00Z" };
  const messages = [newer, ...box.inbox.messages];
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...overview, checkedAt: newer.receivedAt,
    mailboxes: [{ ...box, inbox: { messages, total: 4 } }] });
  click("刷新邮箱");
  await screen.findByText("信件 fresh");
  expect(input()).toHaveValue("只给第一封");
  expect(document.querySelector(".chat-route")).toHaveTextContent("a@reply.invalid");
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...overview, checkedAt: "2026-12-27T00:00:00Z",
    mailboxes: [{ ...box, inbox: { messages: messages.slice(0, -1), total: 3 } }] });
  click("刷新邮箱");
  await screen.findByText(/所选来信已不在当前主题/);
  expect(button("发送")).toBeDisabled();
  expect(input()).toHaveValue("只给第一封");
  click("取消指定回复");
  expect(document.querySelector(".chat-route")).toHaveTextContent("fresh@reply.invalid");
  expect(button("发送")).toBeEnabled();
  expect(sendMail).not.toHaveBeenCalled();
});

it("改名仅影响显示，不把备注交给发信接口，重名联系人继续按原地址区分", async () => {
  const contactBook = { scope: "private", names: { "second@test.invalid": "我的导师" } };
  const twin = { ...other, id: "second", from: "张老师 <second@test.invalid>", subject: "另一门课" };
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, mailboxes: [{ ...box, contactBook,
    inbox: { messages: [...box.inbox.messages, twin], total: 4 } }] });
  vi.mocked(setMailContactName).mockImplementation(async (_, __, ___, name) => ({ name }));
  vi.mocked(sendMail).mockResolvedValue({ sent: true, sentId: "saved" });
  await open();
  click(/^张老师/);
  click("备注");
  expect(screen.getByRole("dialog")).toHaveTextContent("zhang@test.invalid");
  const field = screen.getByLabelText("备注名称");
  fireEvent.change(field, { target: { value: "  我的导师  " } });
  click("保存");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(setMailContactName).toHaveBeenCalledWith(address, "private", "zhang@test.invalid", "我的导师");
  expect(button(/^我的导师\s*zhang@test\.invalid/)).toHaveTextContent("2 个主题");
  expect(button(/^我的导师\s*second@test\.invalid/)).toHaveTextContent("1 个主题");
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/我的导师|contactBook/);
  expect(getMailMessage).not.toHaveBeenCalled();
  await enter(/^报告/);
  expect(document.querySelector(".chat-stamp")).toHaveTextContent("我的导师");
  type("见附件说明");
  click("发送");
  await waitFor(() => expect(input()).toHaveValue(""));
  expect(JSON.stringify(vi.mocked(sendMail).mock.calls)).not.toContain("我的导师");
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: ["reply@test.invalid"] }));
  click("备注");
  expect(screen.getByLabelText("备注名称")).toHaveValue("我的导师");
  click("清除备注");
  await screen.findByRole("button", { name: /^张老师/ });
  expect(document.querySelector(".chat-stamp")).toHaveTextContent("张老师");
  expect(button(/^我的导师/)).toHaveTextContent("1 个主题");
});

it("保存失败保留备注输入，取消编辑不覆盖草稿或原名称", async () => {
  const contactBook = { scope: "own", names: {} };
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, mailboxes: [{ ...box, contactBook }] });
  vi.mocked(setMailContactName).mockRejectedValueOnce(new Error("unavailable"));
  await open();
  await enter(/^报告/);
  type("未发出的文字");
  click("备注");
  fireEvent.change(screen.getByLabelText("备注名称"), { target: { value: "新备注" } });
  click("保存");
  await screen.findByText("备注未保存，请重试。");
  expect(screen.getByLabelText("备注名称")).toHaveValue("新备注");
  click("取消");
  expect(input()).toHaveValue("未发出的文字");
  expect(button(/^张老师/)).toBeVisible();
});

it("结果未知先核对已发送，草稿锁随模式切换保留，确认后才可再次提交", async () => {
  vi.mocked(sendMail).mockRejectedValue(new ApiError("MAIL_UNCERTAIN", "未知"));
  await open();
  await enter(/^考试安排/);
  type("能否改时间");
  click("发送");
  await screen.findByText("发送结果未知");
  expect(input()).toBeDisabled();
  click("查看已发送");
  expect(button("已发送")).toHaveAttribute("aria-pressed", "true");
  click("会话");
  expect(input()).toHaveValue("能否改时间");
  expect(button("发送")).toBeDisabled();
  click("已确认未发出");
  await waitFor(() => expect(button("发送")).toBeEnabled());
  expect(sendMail).toHaveBeenCalledOnce();
});

it("正文已返回但界面尚未更新时，再次检查可见邮件不重复读取", async () => {
  let finish!: (body: { text: string; readSynced: boolean }) => void;
  const response = new Promise<{ text: string; readSynced: boolean }>(resolve => { finish = resolve; });
  vi.mocked(getMailMessage).mockReturnValueOnce(response);
  await open();
  click(/^考试安排/);
  await waitFor(() => expect(getMailMessage).toHaveBeenCalledOnce());
  await act(async () => {
    finish({ text: "考试时间已确认", readSynced: true });
    await response;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(getMailMessage).toHaveBeenCalledOnce();
  expect(screen.getByText("考试时间已确认")).toBeVisible();
});

it("一侧文件夹失败时仍可查看来信，正文失败不误消未读，支持分别重试", async () => {
  vi.mocked(getSentMail).mockRejectedValueOnce(new Error("private"));
  vi.mocked(getMailMessage).mockRejectedValueOnce(new Error("private"));
  await open();
  await screen.findByText(/已发送未更新/);
  click("重试");
  await waitFor(() => expect(button(/^报告/)).toHaveTextContent("3 封"));
  click(/^考试安排/);
  await screen.findByText("正文暂时无法读取");
  expect(button(/^张老师/)).toHaveAccessibleName(/3 封未读/);
  expect(input()).toBeDisabled();
  click("重试");
  await screen.findByText("收到的内容c");
  expect(input()).toBeEnabled();
  expect(button(/^张老师/)).toHaveAccessibleName(/2 封未读/);
  expect(screen.queryByText("private")).toBeNull();
});

it("双向加载更早邮件，旧信回读与回复保留分页信息，历史与正文不进浏览器缓存", async () => {
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, mailboxes: [{ ...box, inbox: { ...box.inbox, total: 4 } }] });
  vi.mocked(getSentMail).mockResolvedValue({ total: 2, messages: [sent] });
  vi.mocked(getMailHistory).mockImplementation(async (_, folder) => folder === "sent" ?
    { total: 2, messages: [{ ...sent, id: "older-sent", subject: "更早主题" }] } :
    { total: 4, messages: [{ ...first, id: "older-in", subject: "更早主题" }] });
  vi.mocked(sendMail).mockResolvedValue({ sent: true });
  await open();
  click("加载更早邮件");
  await screen.findByText("更早主题");
  expect(getMailHistory).toHaveBeenCalledWith("box", "inbox", 3);
  expect(getMailHistory).toHaveBeenCalledWith("box", "sent", 1);
  expect(getMailMessage).not.toHaveBeenCalled();
  await enter(/^更早主题/);
  expect(getMailMessage).toHaveBeenCalledWith("box", "older-in", undefined, 3);
  expect(getMailMessage).toHaveBeenCalledWith("box", "older-sent", "sent", 1);
  expect(snapshots.mail.read()?.mailboxes[0]?.inbox?.messages).toHaveLength(3);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/更早主题|older-in|older-sent|摘要二/);
  type("继续旧主题");
  click("发送");
  await waitFor(() => expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    replyStart: 3, replyToId: "older-in", text: "继续旧主题",
  })));
});

it("新主题预填所选联系人，多个回复地址必须进入写信界面确认", async () => {
  vi.mocked(getMailMessage).mockResolvedValue({ text: "多人通知", replyTo: ["a@test.invalid", "b@test.invalid"] });
  await open();
  click("新主题");
  expect(screen.getByLabelText("收件人")).toHaveValue("zhang@test.invalid");
  expect(screen.getByLabelText("主题")).toHaveValue("");
  click("丢弃草稿");
  click("确认丢弃");
  click(/^考试安排/);
  await screen.findByText("多人通知");
  expect(input()).toBeDisabled();
  click("核对收件人后写信");
  expect(screen.getByLabelText("收件人")).toHaveValue("a@test.invalid, b@test.invalid");
  expect(sendMail).not.toHaveBeenCalled();
});

it("切换 MY 账号后，旧账号迟到的已读回执不能将旧邮箱索引写回缓存", async () => {
  let resolve!: (value: { text: string; readSynced: boolean }) => void;
  vi.mocked(getMailMessage).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await open();
  click(/^考试安排/);
  await waitFor(() => expect(getMailMessage).toHaveBeenCalledTimes(1));
  clearPageCache("my");
  cleanup();
  await act(async () => resolve({ text: "旧账号内容", readSynced: true }));
  expect(snapshots.mail.read()).toBeNull();
});
