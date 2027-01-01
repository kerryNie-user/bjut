import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithToast as render } from "../test-render";
import { ApiError, getMailMessage, getMailOverview, getSentMail, sendMail } from "../api";
import { MailPage } from "../pages/MailPage";

vi.mock("../api", async importOriginal => ({
  ...await importOriginal<typeof import("../api")>(),
  getMailOverview: vi.fn(), getMailMessage: vi.fn(), getSentMail: vi.fn(), sendMail: vi.fn(),
}));
const now = "2026-12-31T03:00:00Z";
const message = { id: "m", from: "来信人 <from@test.invalid>", subject: "来信", unread: false, receivedAt: now,
  to: ["self@test.invalid"], replyTo: ["reply@test.invalid"], cc: ["other@test.invalid"] };
const box = { id: "a", address: "self@test.invalid", unread: 0, inbox: { total: 1, messages: [message] } };
const overview = { checkedAt: now, unread: 0, mailboxes: [box] };
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function open() {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: "写信" }));
  type("收件人", "friend@test.invalid");
  type("主题", "只在此页的草稿");
  type("正文", "未发出的正文");
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("关闭写信窗口保留内存草稿，连点发送只发一次，成功清除草稿", async () => {
  let done!: (result: { sent: true }) => void;
  vi.mocked(sendMail).mockReturnValue(new Promise(resolve => { done = resolve; }));
  await open();
  click("抄送 / 密送");
  type("密送", "secret@test.invalid");
  click("关闭");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(JSON.stringify(localStorage)).not.toMatch(/只在此页的草稿|未发出的正文|secret@test|reply@test|other@test/);
  click("继续写信");
  expect(screen.getByLabelText("正文")).toHaveValue("未发出的正文");
  const submit = button("发送");
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(sendMail).toHaveBeenCalledOnce());
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ sender: box.address, bcc: ["secret@test.invalid"] }));
  click("关闭");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await act(async () => done({ sent: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  click("写信");
  expect(screen.getByLabelText("正文")).toHaveValue("");
});

it("服务器拒绝时可修改，结果未知不重发，查看已发送后仍需手动确认", async () => {
  vi.mocked(sendMail).mockRejectedValueOnce(new ApiError("MAIL_REJECTED", "邮箱拒收")).mockRejectedValueOnce(new TypeError("fetch"));
  vi.mocked(getSentMail).mockResolvedValue({ total: 1, messages: [{ ...message, id: "out", subject: "发件", to: ["friend@test.invalid"] }] });
  vi.mocked(getMailMessage).mockResolvedValue({ text: "发件正文" });
  await open();
  click("发送");
  await within(screen.getByRole("dialog")).findByText("邮箱拒收");
  expect(screen.getByLabelText("收件人")).toHaveValue("friend@test.invalid");
  type("主题", "修改后");
  click("发送");
  await screen.findByRole("button", { name: "已确认未发出" });
  expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
  expect(getSentMail).not.toHaveBeenCalled();
  click("查看已发送");
  fireEvent.click(await screen.findByRole("button", { name: /friend@test.invalid.*发件/ }));
  await screen.findByText("发件正文");
  expect(getMailMessage).toHaveBeenCalledWith("a", "out", "sent");
  expect(getSentMail).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
  click("继续写信");
  click("已确认未发出");
  expect(button("发送")).toBeEnabled();
  expect(sendMail).toHaveBeenCalledTimes(2);
});

it("全部回复只引用当前信件，转发需明确处置已有草稿", async () => {
  vi.mocked(getMailMessage).mockResolvedValue({ text: "原文" });
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /来信人/ }));
  fireEvent.click(await screen.findByRole("button", { name: "全部回复" }));
  expect(screen.getByLabelText("收件人")).toHaveValue("reply@test.invalid");
  expect(screen.getByLabelText("抄送")).toHaveValue("other@test.invalid");
  expect(screen.getByLabelText("密送")).toHaveValue("");
  expect(screen.getByLabelText("主题")).toHaveValue("Re: 来信");
  click("关闭");
  click("转发正文");
  click("丢弃并转发正文");
  expect(screen.getByLabelText("收件人")).toHaveValue("");
  expect(screen.getByLabelText("主题")).toHaveValue("Fwd: 来信");
  click("丢弃草稿");
  click("确认丢弃");
  expect(sendMail).not.toHaveBeenCalled();
  expect(button("写信")).toBeEnabled();
});

it("全部回复保留收件人和抄送，草稿记住不随信发送历史的选择，引用本身不能当作新正文", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  vi.mocked(getMailMessage).mockResolvedValue({ text: "原信内容\n\n> 历史一\n> 历史二" });
  vi.mocked(sendMail).mockResolvedValue({ sent: true });
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /来信人.*来信/ }));
  fireEvent.click(await screen.findByRole("button", { name: "全部回复" }));
  expect(screen.getByLabelText("收件人")).toHaveValue("reply@test.invalid");
  expect(screen.getByLabelText("抄送")).toHaveValue("other@test.invalid");
  expect(screen.getByLabelText("正文")).toHaveValue("");
  expect(screen.getByRole("region", { name: "历史引用" })).toHaveTextContent("历史二");
  click("发送");
  await within(screen.getByRole("dialog")).findByText("请填写正文或添加附件");
  expect(sendMail).not.toHaveBeenCalled();
  type("正文", "这次只发送这一句话");
  fireEvent.click(screen.getByLabelText("随信发送"));
  click("关闭");
  click("继续写信");
  expect(screen.getByLabelText("随信发送")).not.toBeChecked();
  expect(screen.getByLabelText("正文")).toHaveValue("这次只发送这一句话");
  expect(screen.getByText("本次不发送历史引用")).toBeVisible();
  click("发送");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const payload = vi.mocked(sendMail).mock.calls[0]![0];
  expect(payload).toMatchObject({ text: "这次只发送这一句话", replyToId: "m", to: ["reply@test.invalid"], cc: ["other@test.invalid"] });
  expect(payload).not.toHaveProperty("history");
  expect(JSON.stringify([localStorage, sessionStorage, payload])).not.toMatch(/原信内容|历史一|历史二/);
});
