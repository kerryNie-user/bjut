import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useNetworkStatus } from "./useNetworkStatus";

const online = { configured: true, state: "online", environment: "campus", ssid: "bjut_wifi", checking: false };
function response(value: unknown) { return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } }); }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("EventSource", undefined); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shares one request and updates every subscriber after a manual refresh", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response(online)).mockResolvedValueOnce(response({ ...online, state: "captive" }));
  vi.stubGlobal("fetch", fetch);
  const first = renderHook(() => useNetworkStatus());
  const second = renderHook(() => useNetworkStatus());
  await act(async () => {});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(first.result.current.state).toEqual(second.result.current.state);
  await act(async () => first.result.current.reload());
  expect(fetch).toHaveBeenLastCalledWith("/api/network?refresh=1", undefined);
  expect(first.result.current.state).toEqual(second.result.current.state);
  expect(second.result.current.state).toMatchObject({ status: "success", data: { state: "captive" } });
});

it("continues periodic refresh after a completed check and stops after the last subscriber leaves", async () => {
  const fetch = vi.fn(async () => response(online));
  vi.stubGlobal("fetch", fetch);
  const hook = renderHook(() => useNetworkStatus());
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(fetch).toHaveBeenCalledTimes(2);
  hook.unmount();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("polls partial results and exposes a later error instead of leaving a false online state", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response({ ...online, checking: true })).mockRejectedValueOnce(new Error("服务不可用"));
  vi.stubGlobal("fetch", fetch);
  const hook = renderHook(() => useNetworkStatus());
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(hook.result.current.state).toMatchObject({ status: "error", error: { message: "服务不可用" } });
  fetch.mockResolvedValueOnce(response(online));
  act(() => hook.result.current.reload());
  expect(hook.result.current.state.status).toBe("loading");
  await act(async () => {});
  expect(hook.result.current.state).toMatchObject({ status: "success", data: online });
});

it("refreshes when the window regains focus or the device comes online", async () => {
  const fetch = vi.fn(async () => response(online));
  vi.stubGlobal("fetch", fetch);
  renderHook(() => useNetworkStatus());
  await act(async () => {});
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch).toHaveBeenLastCalledWith("/api/network?refresh=1", undefined);
});

it("does not lose a forced refresh behind an ordinary in-flight HTTP request", async () => {
  let complete!: (value: Response) => void;
  const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; })).mockResolvedValueOnce(response(online));
  vi.stubGlobal("fetch", fetch);
  const hook = renderHook(() => useNetworkStatus());
  act(() => hook.result.current.reload());
  await act(async () => complete(response(online)));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith("/api/network?refresh=1", undefined);
});


class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  readyState = 1;
  constructor(readonly url: string) { FakeEventSource.instances.push(this); }
  send(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
function mockEvents() {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
}

it("shares one event connection, pushes updates immediately, and does not poll a healthy stream", async () => {
  mockEvents();
  const fetch = vi.fn(async () => response(online));
  vi.stubGlobal("fetch", fetch);
  const first = renderHook(() => useNetworkStatus());
  const second = renderHook(() => useNetworkStatus());
  await act(async () => {});
  expect(FakeEventSource.instances).toHaveLength(1);
  const connection = FakeEventSource.instances[0]!;
  expect(connection.url).toBe("/api/network/events");
  act(() => { connection.onopen?.(); connection.send({ ...online, state: "captive", checking: true }); });
  expect(first.result.current.state).toMatchObject({ data: { state: "captive", checking: true } });
  expect(second.result.current.state).toEqual(first.result.current.state);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(1);
  first.unmount();
  expect(connection.close).not.toHaveBeenCalled();
  second.unmount();
  expect(connection.close).toHaveBeenCalledOnce();
});

it("falls back on stream disconnection and stops fallback polling after reconnect", async () => {
  mockEvents();
  const fetch = vi.fn(async () => response(online));
  vi.stubGlobal("fetch", fetch);
  renderHook(() => useNetworkStatus());
  await act(async () => {});
  const connection = FakeEventSource.instances[0]!;
  act(() => connection.onopen?.());
  await act(async () => connection.onerror?.());
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(fetch).toHaveBeenCalledTimes(3);
  act(() => { connection.onopen?.(); connection.send(online); });
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not replace a newer pushed transition with a stale HTTP response", async () => {
  mockEvents();
  let complete!: (value: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { complete = resolve; })));
  const hook = renderHook(() => useNetworkStatus());
  act(() => FakeEventSource.instances[0]!.send({ ...online, state: "captive" }));
  await act(async () => complete(response(online)));
  expect(hook.result.current.state).toMatchObject({ data: { state: "captive" } });
});


it("reopens a terminally closed event stream while preserving HTTP fallback", async () => {
  mockEvents();
  vi.stubGlobal("fetch", vi.fn(async () => response(online)));
  renderHook(() => useNetworkStatus());
  await act(async () => {});
  const failed = FakeEventSource.instances[0]!;
  failed.readyState = 2;
  await act(async () => failed.onerror?.());
  expect(failed.close).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(FakeEventSource.instances).toHaveLength(2);
  act(() => FakeEventSource.instances[1]!.send({ ...online, state: "captive" }));
});

it("隔日重开后网络检查失败时保留上次 Wi-Fi 信息，并标记为历史结果", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response(online)).mockRejectedValueOnce(new Error("断网")));
  const initial = renderHook(() => useNetworkStatus());
  await act(async () => {});
  initial.unmount();
  sessionStorage.clear();
  vi.advanceTimersByTime(86_400_000);
  const resumed = renderHook(() => useNetworkStatus());
  expect(resumed.result.current.state).toMatchObject({ data: { checking: true, cached: true, ssid: online.ssid } });
  await act(async () => {});
  expect(resumed.result.current.state).toMatchObject({ data: { checking: false, cached: true, ssid: online.ssid, error: "检查失败" } });
});
