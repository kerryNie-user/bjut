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
  expect(vi.mocked(sendMail).mock.calls[0]![0]).not.toHaveProperty("history");
  expect(input()).toBeDisabled();
  await act(async () => done({ sent: true, sentId: "receipt" }));
  expect(input()).toHaveValue("");
  expect(screen.getAllByText("单独的草稿")).toHaveLength(1);
  expect(getSentMail).toHaveBeenCalledTimes(3);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/草稿|摘要一|收到的内容|group@test|reply@test|receipt/);
});

it("来信下方只保留一个回复入口，打开原信的完整回复窗口，不改写底部草稿", async () => {
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder ? { text: "自己发出的邮件" } : {
    text: "内容" + id + "\n\n> 引用行1\n> 引用行2", replyTo: [id + "@reply.invalid"], cc: ["other@test.invalid"],
  });
  vi.mocked(sendMail).mockResolvedValue({ sent: true, sentId: "local" });
  await open();
  await enter(/^报告/);
  const history = screen.getByRole("list", { name: "往来邮件" });
  await within(history).findByText("内容a");
  const replies = within(history).getAllByRole("button", { name: "回复" });
  expect(replies).toHaveLength(2);
  expect(history.querySelector(".is-mine .chat-reply")).toBeNull();
  expect(within(history).queryByText("回复此封")).toBeNull();
  fireEvent.click(within(history).getAllByText(/邮件详情/)[0]!);
  expect(within(history).getAllByText("全部回复").length).toBeGreaterThan(0);
  type("只给最新来信的草稿");
  fireEvent.click(replies[0]!);
  const dialog = within(screen.getByRole("dialog", { name: "回复" }));
  expect(dialog.getByLabelText("收件人")).toHaveValue("a@reply.invalid");
  expect(dialog.getByLabelText("主题")).toHaveValue("Re: 报告");
  expect(dialog.getByLabelText("正文")).toHaveValue("");
  const quotes = dialog.getByRole("region", { name: "历史引用" });
  expect(quotes.querySelectorAll("blockquote")).toHaveLength(2);
  expect(quotes).toHaveTextContent("内容a");
  expect(quotes).toHaveTextContent("引用行2");
  expect(quotes).not.toHaveTextContent("内容b");
  expect(dialog.getByRole("button", { name: "附件" })).toBeEnabled();
  expect(sendMail).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByLabelText("正文"), { target: { value: "只回复第一封" } });
  fireEvent.click(dialog.getByRole("button", { name: "发送" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sendMail).toHaveBeenCalledOnce();
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    replyToId: "a", to: ["a@reply.invalid"], text: "只回复第一封", cc: [], bcc: [],
    history: [expect.objectContaining({ text: "内容a" }), expect.objectContaining({ text: "引用行1\n引用行2" })],
  }));
  expect(input()).toHaveValue("只给最新来信的草稿");
  expect(document.querySelector(".chat-route")).toHaveTextContent("仅回复 b@reply.invalid");
});

it("关闭回复后草稿仍绑定原信，改回另一封前先确认已有草稿", async () => {
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder ? { text: "我的邮件" } :
    { text: "信件 " + id, replyTo: [id + "@reply.invalid"] });
  await open();
  await enter(/^报告/);
  await screen.findByText("信件 a");
  const replies = screen.getAllByRole("button", { name: "回复" });
  fireEvent.click(replies[0]!);
  fireEvent.change(screen.getByLabelText("正文"), { target: { value: "只给第一封" } });
  click("关闭");
  expect(input()).toHaveValue("");
  fireEvent.click(replies[1]!);
  expect(screen.getByRole("dialog", { name: "有一封未写完的邮件" })).toBeVisible();
  click("继续写信");
  expect(screen.getByLabelText("收件人")).toHaveValue("a@reply.invalid");
  expect(screen.getByLabelText("正文")).toHaveValue("只给第一封");
  click("关闭");
  fireEvent.click(replies[1]!);
  click("丢弃并回复");
  expect(screen.getByLabelText("收件人")).toHaveValue("b@reply.invalid");
  expect(screen.getByLabelText("正文")).toHaveValue("");
  expect(screen.getByRole("region", { name: "历史引用" })).toHaveTextContent("信件 b");
  expect(sendMail).not.toHaveBeenCalled();
});

it("刷新时最近来信变化，底部草稿不能自动改投给新地址", async () => {
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder ? { text: "我的邮件" } :
    { text: "信件 " + id, replyTo: [id + "@reply.invalid"] });
  await open();
  await enter(/^报告/);
  type("写给上一封");
  const newer = { ...latest, id: "fresh", receivedAt: "2026-12-26T00:00:00Z" };
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...overview, checkedAt: newer.receivedAt,
    mailboxes: [{ ...box, inbox: { messages: [newer, other, first], total: 3 } }] });
  click("刷新邮箱");
  await screen.findByText("最近来信已变化");
  expect(input()).toHaveValue("写给上一封");
  expect(button("发送")).toBeDisabled();
  click(/改为回复.*fresh@reply.invalid/);
  expect(input()).toHaveValue("写给上一封");
  expect(button("发送")).toBeEnabled();
  expect(sendMail).not.toHaveBeenCalled();
});

it("气泡只隐藏来信末尾独立成行的发件地址，正文、其他地址和原始引用都保留", async () => {
  const a = "请联系 help@test.invalid，或写信到 zhang@test.invalid。";
  const b = "资料在这里\n\nlab@test.invalid";
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => ({
    text: folder ? "发件原文\n\nzhang@test.invalid" : id === "a"
      ? a + "\n\n  ZHANG@Test.invalid  \n\n> 原文\n> zhang@test.invalid" : b,
    replyTo: ["another@test.invalid"],
  }));
  await open();
  await enter(/^报告/);
  const history = screen.getByRole("list", { name: "往来邮件" });
  await within(history).findByText(a);
  expect(Array.from(history.querySelectorAll(".chat-bubble > .message-text"), node => node.textContent))
    .toEqual([a, "发件原文\n\nzhang@test.invalid", b]);
  expect(history.querySelector(".chat-quote .mail-quote-text")?.textContent).toBe("原文\nzhang@test.invalid");
  expect(history.querySelector(".chat-headers")).toHaveTextContent("zhang@test.invalid");
  expect(history.querySelector(".chat-headers")).toHaveTextContent("another@test.invalid");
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
  expect(button("回复")).toBeDisabled();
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

it("发送回执与已发送编号不同，刷新后只显示一份，连发相同正文仍显示两封", async () => {
  const remote = { ...sent, subject: "回复：报告", receivedAt: "2027-01-01T18:41:00+08:00", summary: "测试" };
  const rows = [sent];
  vi.mocked(getSentMail).mockImplementation(async () => ({ total: rows.length, messages: [...rows] }));
  vi.mocked(getMailMessage).mockImplementation(async (_, id, folder) => folder
    ? { text: id === "a" ? "上一次" : "测试" } : { text: "来信" + id, readSynced: true });
  vi.mocked(sendMail).mockImplementation(async () => {
    const n = rows.length;
    rows.unshift({ ...remote, id: "server-" + n });
    return { sent: true, sentId: "receipt-" + n };
  });
  await open();
  await enter(/^报告/);
  const history = screen.getByRole("list", { name: "往来邮件" });
  for (let n = 1; n <= 2; n++) {
    type("测试");
    click("发送");
    await waitFor(() => expect(getMailMessage).toHaveBeenCalledWith("box", "server-" + n, "sent"));
    await waitFor(() => expect(history.querySelectorAll(".is-mine")).toHaveLength(n + 1));
    expect(within(history).getAllByText("测试")).toHaveLength(n);
    expect(sendMail).toHaveBeenCalledTimes(n);
  }
});

it("从已发送进入会话也刷新两个列表，旧请求晚到不覆盖新结果", async () => {
  let finish!: (data: { total: number; messages: (typeof sent)[] }) => void;
  vi.mocked(getSentMail).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ total: 1, messages: [{ ...sent, id: "fresh-sent", subject: "新发出的通知" }] });
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: "已发送" }));
  await waitFor(() => expect(getSentMail).toHaveBeenCalledOnce());
  const fresh = { ...latest, id: "fresh-in", subject: "新收到的通知" };
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...overview, mailboxes: [
    { ...box, inbox: { messages: [fresh], total: 1 } },
  ] });
  click("会话");
  await screen.findByText("新收到的通知");
  await screen.findByText("新发出的通知");
  expect(getMailOverview).toHaveBeenLastCalledWith(true);
  expect(getSentMail).toHaveBeenCalledTimes(2);
  await act(async () => finish({ total: 1, messages: [sent] }));
  expect(screen.queryByText("报告")).toBeNull();
  expect(button(/^新发出的通知/)).toBeVisible();
  expect(getMailMessage).not.toHaveBeenCalled();
});

it("邮件和会话共用正在读取的正文，切回时不重读、不把摘要当成正文", async () => {
  const row = { ...other, unread: false, summary: "摘要里有历史引用" };
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, mailboxes: [
    { ...box, inbox: { messages: [row], total: 1 } },
  ] });
  vi.mocked(getSentMail).mockResolvedValue({ messages: [], total: 0 });
  let finish!: (data: { text: string }) => void;
  vi.mocked(getMailMessage).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /张老师.*考试安排/ }));
  expect(getMailMessage).toHaveBeenCalledOnce();
  click("会话");
  click(/^考试安排/);
  await screen.findByText("正在读取正文…");
  expect(screen.queryByText(/摘要里有历史引用/)).toBeNull();
  await act(async () => finish({ text: "已核实的正文" }));
  await screen.findByText("已核实的正文");
  click("邮件");
  click(/张老师.*考试安排/);
  expect(screen.getByText("已核实的正文")).toBeVisible();
  click("会话");
  expect(screen.getByText("已核实的正文")).toBeVisible();
  await waitFor(() => expect(input()).toBeEnabled());
  expect(getMailMessage).toHaveBeenCalledOnce();
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/已核实的正文|摘要里有历史引用/);
});

it("切换时同号邮件的头信息改变，旧正文、旧回复地址和旧已读回执都不能串入新邮件", async () => {
  let finish!: (data: { text: string; readSynced: boolean }) => void;
  vi.mocked(getMailMessage).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ text: "新正文", replyTo: ["fresh@test.invalid"] });
  await open();
  click(/^考试安排/);
  await waitFor(() => expect(getMailMessage).toHaveBeenCalledOnce());
  click("邮件");
  const changed = { ...other, receivedAt: "2026-12-25T00:00:00Z", replyTo: ["fresh@test.invalid"] };
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...overview, mailboxes: [
    { ...box, inbox: { messages: [changed, latest, first], total: 3 } },
  ] });
  click("会话");
  await screen.findByText("新正文");
  await act(async () => finish({ text: "旧正文", readSynced: true }));
  expect(screen.queryByText("旧正文")).toBeNull();
  expect(document.querySelector(".chat-route")).toHaveTextContent("fresh@test.invalid");
  expect(button(/^张老师/)).toHaveAccessibleName(/3 封未读/);
  expect(getMailMessage).toHaveBeenCalledTimes(2);
});

it("同一封信的工具栏在气泡下面，展开历史和详情不会改掉回复对象", async () => {
  vi.mocked(getMailMessage).mockResolvedValue({ text: "收到\n> 旧文\n> 旧文第二行", replyTo: ["zhang@test.invalid"] });
  await open();
  await enter(/^考试安排/);
  const letter = screen.getByRole("article").parentElement!;
  const actions = letter.querySelector(".chat-bubble + .chat-actions") as HTMLElement;
  expect(within(actions).getAllByRole("button").map(x => x.textContent)).toEqual(["历史引用", "邮件详情", "回复"]);
  expect(within(screen.getByRole("article")).queryByRole("button")).toBeNull();
  for (const label of ["历史引用", "邮件详情"]) {
    const toggle = button(label);
    const content = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(content).not.toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(content).toBeVisible();
  }
  expect(within(letter).queryByText("回复至")).toBeNull();
  click("回复");
  expect(screen.getByLabelText("收件人")).toHaveValue("zhang@test.invalid");
});

it("从未读筛选进入会话再返回，已经关闭的邮件不再占据未读列表", async () => {
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: "未读" }));
  click(/张老师.*考试安排/);
  await screen.findByText("收到的内容c");
  expect(button(/张老师.*考试安排/)).toHaveAttribute("aria-expanded", "true");
  const confirmed = { ...other, unread: false };
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, unread: 2, mailboxes: [
    { ...box, unread: 2, inbox: { total: 3, messages: [confirmed, latest, first] } },
  ] });
  click("会话");
  await waitFor(() => expect(button("刷新邮箱")).toBeEnabled());
  click("邮件");
  expect(button("未读")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: /考试安排/ })).toBeNull();
  expect(getMailMessage).toHaveBeenCalledOnce();
});

it("刷新失败后仍能看已读正文，手动重试能移除已删除的邮件且不会自动发送草稿", async () => {
  const row = { ...other, unread: false };
  const data = { ...overview, unread: 0, mailboxes: [
    { ...box, unread: 0, inbox: { total: 1, messages: [row] } },
  ] };
  vi.mocked(getMailOverview).mockResolvedValue(data);
  vi.mocked(getSentMail).mockResolvedValue({ messages: [], total: 0 });
  await open();
  await enter(/^考试安排/);
  type("暂存的文字");
  click("邮件");
  vi.mocked(getMailOverview).mockRejectedValueOnce(new Error("mock unavailable"));
  click("会话");
  await screen.findByText(/已保留上次结果/);
  expect(input()).toHaveValue("暂存的文字");
  expect(screen.getByText("收到的内容c")).toBeVisible();
  vi.mocked(getMailOverview).mockResolvedValueOnce({ ...data, mailboxes: [
    { ...box, unread: 0, inbox: { total: 0, messages: [] } },
  ] });
  click("刷新邮箱");
  await waitFor(() => expect(screen.queryByText("收到的内容c")).toBeNull());
  expect(sendMail).not.toHaveBeenCalled();
  expect(getMailMessage).toHaveBeenCalledOnce();
});
