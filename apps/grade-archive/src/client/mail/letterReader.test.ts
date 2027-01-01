import { afterEach, expect, it, vi } from "vitest";
import { getMailMessage } from "../api";
import { createLetterReader } from "./letterReader";

vi.mock("../api", () => ({ getMailMessage: vi.fn() }));
const api = vi.mocked(getMailMessage);
const row = { id: "same", from: "a@example.invalid", subject: "进度", receivedAt: "2026-01-21T00:00:00Z", unread: false };

afterEach(() => { vi.resetAllMocks(); });

it("只复用当前邮箱同文件夹、同一邮件的结果，收件人或来源变化时重新获取", async () => {
  const a = createLetterReader("left");
  const b = createLetterReader("right");
  api.mockResolvedValue({ text: "内容" });
  const first = a.read(row, false);
  expect(a.read(row, false)).toBe(first);
  await first;
  await a.read(row, false);
  expect(api).toHaveBeenCalledOnce();
  expect(a.peek(row, false)).toEqual({ text: "内容" });
  expect(a.peek(row, true)).toBeUndefined();
  expect(b.peek(row, false)).toBeUndefined();
  for (const change of [{ from: "b@example.invalid" }, { replyTo: ["b@example.invalid"] }, { summary: "已修改" },
    { subject: "新主题" }, { pageStart: 20 }, { unread: true }]) {
    expect(a.peek({ ...row, ...change }, false)).toBeUndefined();
  }
  await b.read(row, false);
  await a.read(row, true);
  expect(api).toHaveBeenCalledTimes(3);
});

it("失败和已读状态未同步的请求可重试，超大邮件不驻留，正文最多保留 40 封", async () => {
  const reader = createLetterReader("box");
  api.mockRejectedValueOnce(new Error("无响应")).mockResolvedValueOnce({ text: "内容", readSynced: false })
    .mockResolvedValueOnce({ text: "文".repeat(128 * 1024 + 1) }).mockResolvedValue({ text: "已确认" });
  await expect(reader.read(row, false)).rejects.toThrow("无响应");
  await reader.read(row, false);
  expect(reader.peek(row, false)).toBeUndefined();
  await reader.read(row, false);
  expect(reader.peek(row, false)).toBeUndefined();
  await reader.read(row, false);
  expect(reader.peek(row, false)?.text).toBe("已确认");
  for (let i = 0; i < 40; i++) await reader.read({ ...row, id: String(i) }, false);
  expect(reader.peek(row, false)).toBeUndefined();
  expect(reader.peek({ ...row, id: "39" }, false)?.text).toBe("已确认");
});
