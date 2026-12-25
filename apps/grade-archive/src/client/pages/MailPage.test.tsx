import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { MailOverview } from "../../domain/campus";
import { ApiError, getMailMessage, getMailOverview, openMailbox } from "../api";
import { MailPage } from "./MailPage";

vi.mock("../api", async importOriginal => ({
  ...await importOriginal<typeof import("../api")>(),
  getMailOverview: vi.fn(), getMailMessage: vi.fn(), openMailbox: vi.fn(),
}));

const checkedAt = "2026-12-16T09:00:00Z";
const address = "test@example.org";
const box = { id: "a", address, unread: 1, inbox: { total: 42, messages: [
  { id: "01", from: "课程组", subject: "补充资料", unread: false, receivedAt: checkedAt, summary: "已读摘要" },
  { id: "02", from: "教务处", subject: "考试安排", unread: true, receivedAt: checkedAt, summary: "<b>考试地点</b>" },
  { id: "03", from: "图书馆", subject: "借阅提醒", unread: false, receivedAt: checkedAt },
] } };
const overview: MailOverview = { checkedAt, unread: 1, mailboxes: [box] };

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

it("仅展开时读取全文，切换未读筛选和重新展开同一邮件无需再次查询", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  const text = "本学期考试安排\n\n" + "第一部分\n".repeat(100) + "\n结束语。";
  vi.mocked(getMailMessage).mockResolvedValue({ text, readSynced: true });
  render(<StrictMode><MailPage /></StrictMode>);
  expect(await screen.findByText(address)).toBeVisible();
  expect(getMailOverview).toHaveBeenCalledOnce();
  expect(getMailOverview).toHaveBeenCalledWith(false);
  expect(screen.getByText("最近 3 封 · 共 42 封")).toBeVisible();
  expect(getMailMessage).not.toHaveBeenCalled();
  const message = screen.getByRole("button", { name: /考试安排/ });
  expect(within(message).getByRole("img", { name: "未读" })).toBeInTheDocument();
  fireEvent.click(message);
  const body = await screen.findByText(/结束语/);
  expect(body.textContent).toBe(text);
  expect(within(message).getByRole("img", { name: "已读" })).toBeVisible();
  expect(document.querySelector(".campus-metric strong")).toHaveTextContent("0封");
  expect(screen.queryByText("<b>考试地点</b>")).toBeNull();
  expect(getMailMessage).toHaveBeenCalledWith("a", "02");
  expect(message).toHaveAttribute("aria-expanded", "true");
  expect(message).toHaveAttribute("aria-controls", screen.getByRole("article", { name: "邮件正文" }).id);
  fireEvent.click(screen.getByRole("button", { name: "未读" }));
  expect(screen.getByText("考试安排")).toBeVisible();
  expect(screen.queryByText("借阅提醒")).toBeNull();
  expect(body).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "全部" }));
  expect(screen.getByText("借阅提醒")).toBeVisible();
  fireEvent.click(message);
  expect(screen.queryByRole("article")).toBeNull();
  fireEvent.click(message);
  expect(screen.getByText(/结束语/).textContent).toBe(text);
  expect(getMailMessage).toHaveBeenCalledOnce();
  expect(openMailbox).not.toHaveBeenCalled();
});

it("没有摘要的邮件也能展开，文字只链接合法网页，不渲染外部图片或可执行内容", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  const url = "https://library.example.org/details?a=b&id=7";
  const text = '借阅信息（' + url + '）。\n<img src="cid:mail"><script>test</script>\njavascript:alert(1) http://bad@host.test/ https://%';
  vi.mocked(getMailMessage).mockResolvedValue({ text });
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /借阅提醒/ }));
  const link = await screen.findByRole("link", { name: url });
  expect(getMailMessage).toHaveBeenCalledWith("a", "03");
  expect(link).toHaveAttribute("href", url);
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  const article = screen.getByRole("article");
  expect(article.textContent).toBe(text);
  expect(article.querySelector("img, script, iframe")).toBeNull();
  expect(within(article).getAllByRole("link")).toHaveLength(1);
});

it("纯文本内的网页链接标签显示为可点击的文字，保留换行、标点和其他原文", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  const other = '<a href="javascript:alert(1)">忽略</a>';
  const text = "阅读 <a href='https://example.org/?a=1&amp;b=2'>课程通知</a>。\n参考 https://example.org/x.\n" + other;
  vi.mocked(getMailMessage).mockResolvedValue({ text });
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /补充资料/ }));
  const link = await screen.findByRole("link", { name: "课程通知" });
  expect(link).toHaveAttribute("href", "https://example.org/?a=1&b=2");
  const article = screen.getByRole("article");
  expect(article.textContent).toBe("阅读 课程通知。\n参考 https://example.org/x.\n" + other);
  expect(within(article).getAllByRole("link")).toHaveLength(2);
});

it("读取失败时标清邮件摘要，重试成功后显示整封信件", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  vi.mocked(getMailMessage).mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ text: "完整安排已更新" });
  render(<MailPage />);
  fireEvent.click(await screen.findByRole("button", { name: /考试安排/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取邮件正文");
  expect(screen.getByText("邮件摘要")).toBeVisible();
  expect(screen.getByText("<b>考试地点</b>")).toBeVisible();
  expect(screen.getByRole("article").querySelector("b")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("完整安排已更新")).toBeVisible();
  expect(screen.queryByText("邮件摘要")).toBeNull();
  expect(getMailMessage).toHaveBeenCalledTimes(2);
});

it("收起和重开不重复发送请求，刷新后的新邮件不接收同位置旧邮件的迟到响应", async () => {
  vi.mocked(getMailOverview).mockResolvedValueOnce(overview).mockResolvedValueOnce({
    ...overview, mailboxes: [{ ...box, inbox: { total: 1, messages: [
      { ...box.inbox.messages[0]!, id: "04", subject: "新邮件" },
    ] } }],
  });
  let finish!: (value: { text: string }) => void;
  vi.mocked(getMailMessage).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ text: "新正文" });
  render(<MailPage />);
  const row = await screen.findByRole("button", { name: /补充资料/ });
  fireEvent.click(row);
  expect(screen.getByText("正在读取全文…")).toBeVisible();
  fireEvent.click(row);
  fireEvent.click(row);
  expect(getMailMessage).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "刷新邮箱" }));
  const refreshed = await screen.findByRole("button", { name: /新邮件/ });
  expect(refreshed).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(refreshed);
  expect(await screen.findByText("新正文")).toBeVisible();
  await act(async () => finish({ text: "旧正文" }));
  expect(screen.queryByText("旧正文")).toBeNull();
  expect(screen.getByText("新正文")).toBeVisible();
});

it("多邮箱分别显示来信和提示，选中的邮箱在无 opener 的新窗口打开", async () => {
  const second = { id: "b", address: "b@example.org", unread: 0, notice: "暂时无法获取邮件" };
  vi.mocked(getMailOverview).mockResolvedValue({ ...overview, mailboxes: [box, second] });
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  vi.mocked(openMailbox).mockImplementation(async () => {
    expect(tab.opener).toBeNull();
    return "/api/mail/launch/once";
  });
  render(<MailPage />);
  expect(await screen.findByText(second.notice)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "进入邮箱 b@example.org" }));
  expect(openMailbox).toHaveBeenCalledWith("b");
  await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(window.location.origin + "/api/mail/launch/once"));
  expect(tab.close).not.toHaveBeenCalled();
});

it("未绑定时提供 MY 门户入口，手动刷新后能显示新邮箱", async () => {
  vi.mocked(getMailOverview).mockResolvedValueOnce({ checkedAt, unread: 0, mailboxes: [] }).mockResolvedValueOnce(overview);
  render(<MailPage />);
  expect(await screen.findByText(/暂无绑定邮箱/)).toBeVisible();
  expect(screen.getByRole("link", { name: "MY 门户" })).toHaveAttribute("href", "https://my.bjut.edu.cn/");
  fireEvent.click(screen.getByRole("button", { name: "刷新邮箱" }));
  expect(await screen.findByText(address)).toBeVisible();
  expect(getMailOverview).toHaveBeenLastCalledWith(true);
});

it("弹窗被拦截时不请求短效入口，入口失败时关闭窗口", async () => {
  vi.mocked(getMailOverview).mockResolvedValue(overview);
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValueOnce(null).mockReturnValue(tab as unknown as Window);
  vi.mocked(openMailbox).mockRejectedValueOnce(new ApiError("MAIL_FAILED", "请重新打开邮箱"))
    .mockResolvedValueOnce("https://example.org/");
  render(<MailPage />);
  const button = await screen.findByRole("button", { name: "进入邮箱" });
  fireEvent.click(button);
  expect(screen.getByRole("alert")).toHaveTextContent("浏览器已拦截");
  expect(openMailbox).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByText("请重新打开邮箱")).toBeVisible();
  expect(tab.close).toHaveBeenCalledOnce();
  fireEvent.click(button);
  await waitFor(() => expect(tab.close).toHaveBeenCalledTimes(2));
  expect(tab.location.replace).not.toHaveBeenCalled();
});

it("登录失败时隐藏先前邮箱数据并提示检查教务凭据", async () => {
  vi.mocked(getMailOverview).mockResolvedValueOnce(overview).mockRejectedValueOnce(new ApiError("AUTHENTICATION_FAILED", "登录失败"));
  render(<MailPage />);
  expect(await screen.findByText(address)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "刷新邮箱" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("登录失败");
  expect(screen.getByRole("link", { name: "检查教务凭据" })).toHaveAttribute("href", "/settings");
  expect(screen.queryByText(address)).toBeNull();
});
