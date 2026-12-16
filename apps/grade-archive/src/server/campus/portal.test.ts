import { expect, it, vi } from "vitest";
import { MyPortal, trustedMailboxLink } from "./portal.js";

const my = "https://my.bjut.edu.cn";
const cas = "https://cas.bjut.edu.cn/login?service=" + encodeURIComponent(my + "/common/actionCasLogin?redirect_url=" + my + "/");
const entry = my + "/common/actionCasLogin?ticket=one-time";
const link = "https://mail.bjut.edu.cn/coremail/main.jsp?sid=mail-session";
const account = { username: "student", password: "test-password" };
const loginForm = '<form id="loginForm"><input name="execution" value="nonce"></form>';
const box = { id: 9, email: "student@example.org", total: "1", loginurl: link };
const redirect = (location: string, cookie: string) => new Response(null, {
  status: 302, headers: { location, "set-cookie": cookie + "; Path=/; Secure; HttpOnly" },
});
const result = (d: unknown) => Response.json({ e: 0, d });
function normalLogin() {
  return vi.fn<typeof fetch>()
    .mockResolvedValueOnce(redirect(cas, "site=first"))
    .mockResolvedValueOnce(new Response(loginForm, { headers: { "set-cookie": "cas=init; Secure" } }))
    .mockResolvedValueOnce(redirect(entry, "cas=granted"))
    .mockResolvedValueOnce(redirect(my + "/", "site=active"));
}

it("uses the standard CAS form, separates host cookies, and only lists messages", async () => {
  const http = normalLogin()
    .mockResolvedValueOnce(result([box]))
    .mockResolvedValueOnce(Response.json({ code: "S_OK", total: 26, var: [
      { id: "1:a", from: "A", receivedDate: "2026-12-01 08:30:00", flags: {}, subject: "通知", summary: " 最新通知 ", to: "private" },
      { id: "1:b", sender: "B", receivedDate: "2026-12-01 08:20:00", flags: { read: true }, subject: "" },
    ] }))
    .mockResolvedValueOnce(result({ balance: 0 }));
  const client = await MyPortal.login(account, http);
  const mail = await client.mail();
  expect(mail).toMatchObject({ unread: 1, mailboxes: [{
    id: "9", address: box.email, unread: 1,
    inbox: { total: 26, messages: [
      { id: "1:a", from: "A", receivedAt: "2026-12-01T08:30:00+08:00", subject: "通知", unread: true, summary: "最新通知" },
      { from: "B", subject: "（无主题）", unread: false },
    ] },
  }] });
  expect(JSON.stringify(mail)).not.toMatch(/mail-session|private|test-password|nonce/);
  expect(await client.balance()).toBe(0);
  const calls = http.mock.calls;
  const cookie = (index: number) => new Headers(calls[index]?.[1]?.headers).get("cookie");
  expect(cookie(1)).toBeNull();
  expect(cookie(2)).toBe("cas=init");
  expect(cookie(3)).toBe("site=first");
  expect(cookie(4)).toBe("site=active");
  expect(cookie(5)).toBeNull();
  expect(calls[2]![1]!.redirect).toBe("manual");
  expect(Object.fromEntries(calls[2]![1]!.body as URLSearchParams)).toMatchObject({ ...account, execution: "nonce", _eventId: "submit" });
  expect(new URL(String(calls[5]![0])).searchParams.get("func")).toBe("mbox:listMessages");
  expect(JSON.parse(String(calls[5]![1]!.body))).toMatchObject({ fid: 1, limit: 20, desc: true });
  expect(calls[5]![1]!.redirect).toBe("error");
});

it("rejects foreign CAS URLs, service targets, challenges and failed logins without retry", async () => {
  for (const first of [cas.replace("cas.bjut", "other.bjut"), cas + "other", cas.replace("https", "http")]) {
    const http = vi.fn<typeof fetch>().mockResolvedValueOnce(redirect(first, "test=1"));
    await expect(MyPortal.login(account, http)).rejects.toMatchObject({ code: "CAMPUS_UNAVAILABLE" });
    expect(http).toHaveBeenCalledOnce();
  }
  const challenge = vi.fn<typeof fetch>().mockResolvedValueOnce(redirect(cas, "test=1"))
    .mockResolvedValueOnce(new Response(loginForm + '<script>var config={"captcha":true}</script>'));
  await expect(MyPortal.login(account, challenge)).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
  expect(challenge).toHaveBeenCalledTimes(2);
  const failure = vi.fn<typeof fetch>().mockResolvedValueOnce(redirect(cas, "test=1"))
    .mockResolvedValueOnce(new Response(loginForm)).mockResolvedValueOnce(new Response(loginForm));
  await expect(MyPortal.login(account, failure)).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
  expect(failure).toHaveBeenCalledTimes(3);
});

it("keeps unread counts when the inbox is unavailable and rejects unsafe destinations", async () => {
  const http = normalLogin()
    .mockResolvedValueOnce(result([box]))
    .mockRejectedValueOnce(new Error("private URL with sid"))
    .mockResolvedValueOnce(result([]))
    .mockResolvedValueOnce(result([box]))
    .mockResolvedValueOnce(result({ balance: null }));
  const client = await MyPortal.login(account, http);
  const data = await client.mail();
  expect(data.mailboxes[0]).toMatchObject({ unread: 1, notice: expect.any(String) });
  expect(JSON.stringify(data)).not.toContain("private");
  expect((await client.mail()).mailboxes).toEqual([]);
  await expect(client.mailboxLink("42")).rejects.toThrow();
  await expect(client.balance()).rejects.toThrow();
  for (const value of [link.replace("https:", "http:"), link.replace("mail.bjut", "attacker.bjut"),
    link + "&next=other", link + "#fragment", link.replace("main.jsp", "other.jsp"), "not-a-url"]) {
    expect(() => trustedMailboxLink(value)).toThrow();
  }
  expect(trustedMailboxLink(link).href).toBe(link);
});
