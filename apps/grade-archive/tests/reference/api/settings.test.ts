import { describe, expect, it, vi } from "vitest";
import { AuthenticationError } from "../../../src/domain/errors.js";

import type { CredentialStore } from "../credentials/keychain.js";
import { buildServer } from "../index.js";
import type { LocalDomainController } from "../local-domain/service.js";

class MemoryCredentialStore implements CredentialStore {
  password: string | null = null;

  async save(_username: string, password: string): Promise<void> {
    this.password = password;
  }

  async read(_username: string): Promise<string> {
    if (this.password === null) throw new Error("missing password");
    return this.password;
  }

  async has(_username: string): Promise<boolean> {
    return this.password !== null;
  }

  async delete(_username: string): Promise<void> {
    this.password = null;
  }
}

describe("settings APIs", () => {
  it("首次连接验证通过才保存密码，同步复用登录结果，旧页面不能覆盖已配置账号", async () => {
    const store = new MemoryCredentialStore();
    const fetchGrades = vi.fn().mockRejectedValueOnce(new AuthenticationError("密码错误")).mockResolvedValue({ courses: [] });
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: store,
      gradeSyncAdapter: { fetchGrades }, enableScheduler: true });
    try {
      const headers = { origin: "http://bjut.com", "x-csrf-token": (await app.inject("/api/session")).json().csrfToken };
      const setup = (password: string) => app.inject({ method: "POST", url: "/api/setup", headers, payload: { username: "student", password } });
      expect((await setup("")).statusCode).toBe(400);
      expect((await setup("incorrect")).statusCode).toBe(401);
      expect(store.password).toBeNull();
      expect((await app.inject("/api/settings")).json().username).toBe("");
      expect((await setup("fixture-password")).statusCode).toBe(204);
      expect(store.password).toBe("fixture-password");
      expect((await app.inject("/api/settings")).json()).toMatchObject({ username: "student", hasPassword: true });
      expect((await app.inject("/api/sync-runs")).json()[0].status).toBe("succeeded");
      expect((await setup("other")).statusCode).toBe(409);
      expect(store.password).toBe("fixture-password");
      expect(fetchGrades).toHaveBeenCalledTimes(2);
    } finally { await app.close(); }
  });
  it("notifies the network service after credentials are saved or removed", async () => {
    const credentialsChanged = vi.fn();
    const app = buildServer({
      databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore(),
      networkService: {
        status: async () => ({ configured: false, state: "unknown", environment: "unknown", ssid: null }),
        login: async () => ({ success: false, state: "unknown", environment: "unknown", message: "fixture" }),
        credentialsChanged,
      },
    });
    const { csrfToken } = (await app.inject({ method: "GET", url: "/api/session" })).json<{ csrfToken: string }>();
    const headers = { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken };
    expect((await app.inject({ method: "PUT", url: "/api/settings/credentials", headers, payload: { username: "fixture", password: "fixture-password" } })).statusCode).toBe(204);
    expect(credentialsChanged).toHaveBeenCalledOnce();
    expect((await app.inject({ method: "DELETE", url: "/api/settings/credentials", headers })).statusCode).toBe(204);
    expect(credentialsChanged).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("stores a password without returning it", async () => {
    const credentials = new MemoryCredentialStore();
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: credentials });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const save = await app.inject({
      method: "PUT",
      url: "/api/settings/credentials",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { username: "student", password: "secret" },
    });
    expect(save.statusCode).toBe(204);

    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      username: "student",
      hasPassword: true,
      syncTime: "08:30",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
      weightedOnly: false,
      localDomain: "bjut.com",
    });
    expect(JSON.stringify(response.json())).not.toContain("secret");
    await app.close();
  });

  it("stores a normalized local domain independently", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore() });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const save = await app.inject({
      method: "PATCH",
      url: "/api/settings/local-domain",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { localDomain: " GRADES.BJUT.LOCAL " },
    });

    expect(save.statusCode).toBe(204);
    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.json()).toMatchObject({ localDomain: "grades.bjut.local" });
    await app.close();
  });

  it("rejects an invalid local domain", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore() });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "PATCH",
      url: "/api/settings/local-domain",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { localDomain: "http://bjut.com" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "INVALID_REQUEST", message: "本地域名无效" });
    await app.close();
  });

  it("applies the stored domain before accepting a service restart", async () => {
    const applied: string[] = [];
    const localDomainController: LocalDomainController = {
      async applyAndRestart(domain) { applied.push(domain); },
    };
    const app = buildServer({
      databasePath: ":memory:",
      logger: false,
      credentialStore: new MemoryCredentialStore(),
      localDomainController,
    });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "POST",
      url: "/api/settings/restart",
      headers: { origin: "http://bjut.com", host: "bjut.com", "x-csrf-token": csrfToken },
    });

    expect(response.statusCode).toBe(202);
    expect(applied).toEqual(["bjut.com"]);
    await app.close();
  });

  it("stores the global weighted-only display setting", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore() });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const save = await app.inject({
      method: "PUT",
      url: "/api/settings",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: {
        syncTime: "07:40",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: true,
      },
    });
    expect(save.statusCode).toBe(204);

    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.json()).toMatchObject({
      syncTime: "07:40",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
      weightedOnly: true,
    });
    await app.close();
  });

  it("updates the weighted-only display setting independently", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore() });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const save = await app.inject({
      method: "PATCH",
      url: "/api/settings/weighted-only",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { weightedOnly: true },
    });
    expect(save.statusCode).toBe(204);

    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.json()).toMatchObject({
      syncTime: "08:30",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
      weightedOnly: true,
    });
    await app.close();
  });

  it("updates sync settings independently", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, credentialStore: new MemoryCredentialStore() });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const save = await app.inject({
      method: "PATCH",
      url: "/api/settings/sync",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { syncTime: "07:40", baseUrl: "https://jwglxt.bjut.edu.cn/" },
    });
    expect(save.statusCode).toBe(204);

    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.json()).toMatchObject({
      syncTime: "07:40",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
      weightedOnly: false,
    });
    await app.close();
  });
});
