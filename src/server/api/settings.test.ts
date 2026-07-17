import { describe, expect, it } from "vitest";

import type { CredentialStore } from "../credentials/keychain.js";
import { buildServer } from "../index.js";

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
    });
    expect(JSON.stringify(response.json())).not.toContain("secret");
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
