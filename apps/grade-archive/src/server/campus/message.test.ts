import { expect, it, vi } from "vitest";
import { htmlToText, readMessage } from "./message.js";

const login = new URL("https://mail.bjut.edu.cn/coremail/main.jsp?sid=session");
const text = { id: 1, contentType: "text/plain" };
const html = { id: 2, contentType: "text/html" };
const parts = (body: object) => Response.json({ code: "S_OK", var: body });
const richBody = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=UTF-8" } });

it("reads only the complete inline text of the selected message, with markRead disabled", async () => {
  const source = "第一段\r\n\r\n" + "完整正文".repeat(3500) + "\r\n签名";
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(parts({ text, html, attachments: [ { id: 3 } ] }))
    .mockResolvedValueOnce(new Response(source));
  const body = await readMessage(login, "1:test", transport);
  expect(body.text).toBe(source.replace(/\r\n/g, "\n"));
  expect(transport).toHaveBeenCalledTimes(2);
  const [first, last] = transport.mock.calls;
  expect(JSON.parse(String(first![1]!.body))).toEqual({ id: "1:test", markRead: false });
  const target = new URL(String(last![0]));
  expect(target.origin).toBe(login.origin);
  expect(Object.fromEntries(target.searchParams)).toEqual({ sid: "session", func: "mbox:getMessageData", mid: "1:test", part: "1" });
  expect(transport.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
});

it("keeps paragraphs, line breaks and the actual link in HTML without loading elements", async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(parts({ html }))
    .mockResolvedValueOnce(richBody('<p>第一段 &amp; 试验<br>第二行</p><img src="https://tracker.invalid"/>' +
      '<style>body{display:none}</style><script>runCode()</script><p hidden>hidden</p><div style="display:none">hidden</div>' +
      '<p><a href="https://example.org/letter">阅读</a><a href="javascript:runCode()">其他</a></p><p>结束</p>'));
  const value = await readMessage(login, "1:test", transport);
  expect(value.text).toContain("第一段 & 试验\n第二行");
  expect(value.text).toContain("阅读 https://example.org/letter");
  expect(value.text).toMatch(/结束$/);
  expect(value.text).not.toMatch(/runCode|tracker|hidden|<script|display|javascript:/);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(htmlToText("<pre>Hello\n  world\nend</pre>")).toBe("Hello\n  world\nend");
});

it("uses HTML when the plain part is empty and supports non UTF-8 text", async () => {
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(parts({ text, html })).mockResolvedValueOnce(new Response(""))
    .mockResolvedValueOnce(richBody("<p>完整内容</p>"))
    .mockResolvedValueOnce(parts({ text }))
    .mockResolvedValueOnce(new Response(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]), {
      headers: { "content-type": "text/plain; charset=gbk" },
    }));
  expect(await readMessage(login, "1:test", transport)).toEqual({ text: "完整内容" });
  expect(await readMessage(login, "1:test", transport)).toEqual({ text: "中文" });
});

it("rejects expired sessions and partial or incorrect responses without echoing data", async () => {
  const transport = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("sid=secret"))
    .mockResolvedValueOnce(Response.json({ code: "EXPIRED" }))
    .mockResolvedValueOnce(parts({ text })).mockResolvedValueOnce(richBody("login"))
    .mockResolvedValueOnce(parts({ text })).mockResolvedValueOnce(new Response("truncated", { status: 206 }));
  for (let n = 0; n < 4; n++) {
    await expect(readMessage(login, "1:test", transport)).rejects.toMatchObject({
      code: "CAMPUS_UNAVAILABLE", message: expect.not.stringMatching(/secret|login|truncated/),
    });
  }
});

it("marks only the requested unread message after retrieving the body, preserving text on write failure", async () => {
  for (const ok of [true, false]) {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(parts({ text })).mockResolvedValueOnce(new Response("正文"))
      .mockResolvedValueOnce(Response.json({ code: ok ? "S_OK" : "EXPIRED" }));
    expect(await readMessage(login, "1:x", transport, true)).toEqual({ text: "正文", readSynced: ok });
    expect(transport.mock.calls.map(([, init]) => init?.body && JSON.parse(String(init.body))))
      .toEqual([{ id: "1:x", markRead: false }, undefined, { id: "1:x", markRead: true }]);
  }
  const failed = vi.fn<typeof fetch>().mockResolvedValueOnce(parts({ text })).mockRejectedValueOnce(new Error());
  await expect(readMessage(login, "1:x", failed, true)).rejects.toThrow();
  expect(failed).toHaveBeenCalledTimes(2);
});
