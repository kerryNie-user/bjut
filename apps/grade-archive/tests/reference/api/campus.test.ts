import { expect, it, onTestFinished, vi } from "vitest";

import type { MailOverview, NetworkBilling } from "../../../src/domain/campus.js";
import { AuthenticationError } from "../../../src/domain/errors.js";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { buildServer } from "../index.js";

const checkedAt = "2026-12-16T05:00:00Z";
const target = "https://mail.bjut.edu.cn/coremail/main.jsp?sid=private-session";
const overview: MailOverview = { checkedAt, unread: 3, mailboxes: [{ id: "45", address: "test@example.org", unread: 3 }] };
const bill: NetworkBilling = {
  checkedAt, source: "jfself", balance: 0.1234,
  subscriptions: [{ name: "月套餐", status: "使用中" }, { name: "默认套餐", status: "已预约" }],
};

async function fixture() {
  const database = createDatabase(":memory:");
  const settings = new SettingsRepository(database);
  settings.set("username", "student");
  const read = vi.fn(async () => "credential");
  const mail = vi.fn(async () => overview);
  const mailboxLink = vi.fn(async (_id: string) => new URL(target));
  const balance = vi.fn(async () => 0);
  const message = vi.fn(async (_box: string, _id: string) => ({ text: "全文\n结尾", readSynced: true }));
  const login = vi.fn(async () => ({ mail, mailboxLink, message, balance }));
  const billing = vi.fn(async () => bill);
  const app = buildServer({
    database, logger: false, portalLogin: login, billingClient: { fetch: billing },
    credentialStore: { read, has: vi.fn(), save: vi.fn(), delete: vi.fn() },
  });
  onTestFinished(() => app.close());
  const { csrfToken } = (await app.inject("/api/session")).json();
  const headers = { origin: "http://127.0.0.1:4319", "x-csrf-token": csrfToken };
  const post = (url: string, payload = {}) => app.inject({ method: "POST", url, headers, payload });
  const launch = async () => (await post("/api/mail/open", { id: "45" })).json<{ path: string }>().path;
  return { app, settings, read, login, billing, mail, message, mailboxLink, balance, headers, post, launch };
}

it("protects private queries, validates parameters and never takes a password or a login address from the page", async () => {
  const { app, settings, post, read } = await fixture();
  for (const url of ["/api/mail", "/api/mail/message", "/api/mail/open", "/api/network/billing"]) {
    expect((await app.inject({ method: "POST", url })).statusCode).toBe(403);
    expect((await post(url, { id: "45", loginurl: target, password: "other" })).statusCode).toBe(400);
  }
  settings.set("username", "");
  expect((await post("/api/mail")).json().code).toBe("MISSING_CREDENTIALS");
  expect((await post("/api/network/billing")).json().code).toBe("MISSING_CREDENTIALS");
  expect(read).not.toHaveBeenCalled();
});

it("reads only the selected inbox message and never caches its body across requests", async () => {
  const { post, mail, message, settings } = await fixture();
  mail.mockResolvedValueOnce({ checkedAt, unread: 1, mailboxes: [{
    id: "box", address: "reader@example.org", unread: 1, inbox: { total: 1, messages: [
      { id: "1:abc", subject: "通知", from: "学校", receivedAt: checkedAt, unread: true },
    ] },
  }] });
  const path = "/api/mail/message";
  const item = { mailboxId: "box", messageId: "1:abc" };
  await post("/api/mail");
  expect((await post(path, { ...item, messageId: "different" })).statusCode).toBe(400);
  expect((await post(path, { ...item, mailboxId: "wrong" })).statusCode).toBe(400);
  expect(message).not.toHaveBeenCalled();
  const response = await post(path, item);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.json()).toEqual({ text: "全文\n结尾", readSynced: true });
  expect(message).toHaveBeenCalledWith("box", "1:abc", true);
  expect((await post("/api/mail")).json()).toMatchObject({
    unread: 0, mailboxes: [{ unread: 0, inbox: { messages: [{ unread: false }] } }],
  });
  expect(mail).toHaveBeenCalledOnce();
  await post(path, item);
  expect(message).toHaveBeenCalledTimes(2);
  settings.set("username", "another");
  expect((await post(path, item)).statusCode).toBe(400);
  expect(message).toHaveBeenCalledTimes(2);
});

it("deduplicates requests, accepts manual refresh, and clears private results on account change", async () => {
  const { settings, mail, login, billing, post } = await fixture();
  const results = await Promise.all([post("/api/mail"), post("/api/mail")]);
  for (const value of results) {
    expect(value.headers["cache-control"]).toBe("no-store");
    expect(value.json()).toEqual(overview);
  }
  expect(mail).toHaveBeenCalledOnce();
  await post("/api/mail", { refresh: true });
  expect(mail).toHaveBeenCalledTimes(2);
  expect(login).toHaveBeenCalledOnce();
  expect(login).toHaveBeenCalledWith({ username: "student", password: "credential" });
  expect((await post("/api/network/billing")).json()).toEqual(bill);
  await post("/api/network/billing");
  expect(billing).toHaveBeenCalledOnce();
  settings.set("username", "another");
  await post("/api/mail");
  expect(login).toHaveBeenCalledTimes(2);
  await post("/api/network/billing");
  expect(billing).toHaveBeenLastCalledWith({ username: "another", password: "credential" });
});

it("returns MY balance alone when JFSELF authentication fails and preserves real zero and empty subscriptions", async () => {
  const { post, billing, balance } = await fixture();
  billing.mockRejectedValueOnce(new AuthenticationError("private error details"));
  const response = await post("/api/network/billing");
  expect(response.json()).toMatchObject({ source: "my", balance: 0, subscriptions: null, notice: expect.any(String) });
  expect(response.body).not.toContain("private");
  expect(balance).toHaveBeenCalledOnce();
  billing.mockResolvedValueOnce({ ...bill, subscriptions: [] });
  expect((await post("/api/network/billing", { refresh: true })).json()).toMatchObject({ subscriptions: [], balance: 0.1234 });
  expect(balance).toHaveBeenCalledOnce();
});

it("keeps real subscription details if only MY can provide the balance", async () => {
  const { post, billing } = await fixture();
  const traffic = { used: "42996 MB", available: "39856 MB" };
  billing.mockResolvedValueOnce({ ...bill, traffic, balance: null });
  expect((await post("/api/network/billing")).json()).toMatchObject({ source: "my", balance: 0, traffic, subscriptions: bill.subscriptions });
});

it("issues single-use redirects, expires them, and revokes them on credential updates", async () => {
  const { app, launch, mailboxLink, headers } = await fixture();
  const path = await launch();
  expect(path).toMatch(/^\/api\/mail\/launch\/[\w-]{32}$/);
  expect(mailboxLink).toHaveBeenCalledWith("45");
  const opened = await app.inject(path);
  expect(opened.statusCode).toBe(302);
  expect(opened.headers.location).toBe(target);
  expect(opened.headers["referrer-policy"]).toBe("no-referrer");
  expect(opened.headers["cache-control"]).toBe("no-store");
  expect((await app.inject(path)).statusCode).toBe(410);
  const revoked = await launch();
  await app.inject({ method: "PUT", url: "/api/settings/credentials", headers, payload: { username: "student", password: "updated" } });
  expect((await app.inject(revoked)).statusCode).toBe(410);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const expired = await launch();
    vi.advanceTimersByTime(30_001);
    expect((await app.inject(expired)).statusCode).toBe(410);
  } finally { vi.useRealTimers(); }
});

it("discards in-flight results after account change, and keeps upstream secrets out of errors", async () => {
  const { post, settings, mail, mailboxLink } = await fixture();
  let complete!: (data: MailOverview) => void;
  mail.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const task = post("/api/mail").then(response => response);
  await vi.waitFor(() => expect(mail).toHaveBeenCalledOnce());
  settings.set("username", "other");
  complete(overview);
  const stale = await task;
  expect(stale.statusCode).toBe(400);
  expect(stale.body).not.toContain("test@example.org");
  mailboxLink.mockResolvedValueOnce(new URL("https://example.org/?sid=private-session"));
  expect((await post("/api/mail/open", { id: "45" })).statusCode).toBe(502);
  mail.mockRejectedValueOnce(new Error("sid=private-session"));
  const failed = await post("/api/mail");
  expect(failed.statusCode).toBe(502);
  expect(failed.body).not.toContain("private-session");
});
