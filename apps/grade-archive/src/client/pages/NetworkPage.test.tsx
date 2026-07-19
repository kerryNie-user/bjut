import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/ToastProvider";
import { NetworkPage } from "./NetworkPage";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

describe("NetworkPage", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("shows the exact Wi-Fi name and recognized environment while online", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("已联网")).toBeInTheDocument();
    expect(screen.getAllByText("bjut-sushe-5G-pFp4")).toHaveLength(2);
    expect(screen.getByText("宿舍网")).toBeInTheDocument();
    expect(screen.queryByText("未识别")).not.toBeInTheDocument();
  });

  it("shows a detected captive portal without redundant login controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "captive", environment: "dorm", ssid: null })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("等待认证")).toBeInTheDocument();
    expect(screen.getAllByText("宿舍网")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "登录网络" })).not.toBeInTheDocument();
    expect(screen.queryByText("共享凭据")).not.toBeInTheDocument();
  });

  it("rechecks a pending authentication until the network becomes online", async () => {
    vi.useFakeTimers();
    let requests = 0;
    vi.stubGlobal("fetch", vi.fn(async () => json(++requests === 1
      ? { configured: true, state: "captive", environment: "campus", ssid: "bjut_wifi" }
      : { configured: true, state: "online", environment: "campus", ssid: "bjut_wifi" })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);
    await act(async () => {});
    expect(screen.getByText("等待认证")).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText("已联网")).toBeInTheDocument();
    expect(requests).toBe(2);

    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(requests).toBe(2);
  });
});
