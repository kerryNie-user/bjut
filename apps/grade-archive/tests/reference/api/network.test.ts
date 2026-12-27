import { describe, expect, it, vi } from "vitest";

import { buildServer } from "../index.js";

describe("network APIs", () => {
  it("returns current network state without secrets", async () => {
    const network = {
      status: vi.fn(async () => ({ configured: true, state: "captive" as const, environment: "dorm" as const, ssid: "bjut-sushe-5G-pFp4" })),
      login: vi.fn(),
    };
    const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });

    const response = await app.inject({ method: "GET", url: "/api/network" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ configured: true, state: "captive", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" });
    await app.close();
  });

  it("runs network login only for a local CSRF-protected request", async () => {
    const network = {
      status: vi.fn(),
      login: vi.fn(async () => ({
        success: true,
        state: "online" as const,
        environment: "campus" as const,
        message: "校园网认证成功。",
      })),
    };
    const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "POST",
      url: "/api/network/login",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, state: "online" });
    expect(network.login).toHaveBeenCalledOnce();
    await app.close();
  });
});

it("passes explicit refresh requests to the snapshot service", async () => {
  const network = {
    status: vi.fn(), login: vi.fn(),
    snapshot: vi.fn(() => ({ configured: true, state: "unknown" as const, environment: "unknown" as const, ssid: null, checking: true })),
  };
  const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
  await app.inject({ method: "GET", url: "/api/network?refresh=1" });
  expect(network.snapshot).toHaveBeenLastCalledWith(true);
  await app.inject({ method: "GET", url: "/api/network" });
  expect(network.snapshot).toHaveBeenLastCalledWith(false);
  expect(network.status).not.toHaveBeenCalled();
  await app.close();
});

it("opens the Wi-Fi permission explanation only for an explicit protected request", async () => {
  const network = { status: vi.fn(), login: vi.fn(), authorizeWifi: vi.fn(async () => ({opened:true})) };
  const app=buildServer({databasePath:':memory:',logger:false,networkService:network});
  const rejected=await app.inject({method:'POST',url:'/api/network/wifi-authorization'});
  expect(rejected.statusCode).toBe(403);
  expect(network.authorizeWifi).not.toHaveBeenCalled();
  const session=await app.inject({method:'GET',url:'/api/session'});
  const response=await app.inject({method:'POST',url:'/api/network/wifi-authorization',headers:{origin:'http://127.0.0.1:4318','x-csrf-token':session.json().csrfToken}});
  expect(response.json()).toEqual({opened:true});
  expect(network.authorizeWifi).toHaveBeenCalledOnce();
  await app.close();
});

it("returns an explicit unavailable response when network events are unsupported", async () => {
  const network = { status: vi.fn(), login: vi.fn() };
  const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
  const response = await app.inject({ method: "GET", url: "/api/network/events" });
  expect(response.statusCode).toBe(503);
  expect(response.json().code).toBe("NETWORK_EVENTS_UNAVAILABLE");
  await app.close();
});

it("applies the existing host guard before opening an event stream", async () => {
  const subscribe = vi.fn(() => () => {});
  const app = buildServer({ databasePath: ":memory:", logger: false, networkService: { status: vi.fn(), login: vi.fn(), subscribe } });
  const response = await app.inject({ method: "GET", url: "/api/network/events", headers: { host: "untrusted.example" } });
  expect(response.statusCode).toBe(403);
  expect(subscribe).not.toHaveBeenCalled();
  await app.close();
});

it("streams live updates and unsubscribes when the browser disconnects", async () => {
  const { get } = await import("node:http");
  type Status = import("../network/network-service.js").NetworkStatus;
  const initial: Status = { configured: true, state: "online", environment: "campus", ssid: "bjut_wifi" };
  let push!: (status: Status) => void;
  const unsubscribe = vi.fn();
  const network = { status: vi.fn(), login: vi.fn(), snapshot: () => initial, subscribe: (listener: (status: Status) => void) => { push = listener; return unsubscribe; } };
  const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => get(`${url}/api/network/events`, resolve).on("error", reject));
  try {
    expect(response.headers["content-type"]).toContain("text/event-stream");
    const chunks = response[Symbol.asyncIterator]();
    expect(String((await chunks.next()).value)).toContain('"state":"online"');
    push({ ...initial, state: "captive" });
    expect(String((await chunks.next()).value)).toContain('"state":"captive"');
    response.destroy();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  } finally { response.destroy(); await app.close(); }
});

it("closes active streams and their subscriptions during server shutdown", async () => {
  const { get } = await import("node:http");
  const unsubscribe = vi.fn();
  const network = { status: vi.fn(), login: vi.fn(), snapshot: () => ({ configured: true, state: "online" as const, environment: "campus" as const, ssid: null }), subscribe: () => unsubscribe };
  const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => get(`${url}/api/network/events`, resolve).on("error", reject));
  response.resume();
  await app.close();
  expect(unsubscribe).toHaveBeenCalledOnce();
  response.destroy();
});
