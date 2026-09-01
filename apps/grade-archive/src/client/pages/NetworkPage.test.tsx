import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  it("shows a detected captive portal with an explicit login control", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "captive", environment: "dorm", ssid: null })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("等待认证")).toBeInTheDocument();
    expect(screen.getAllByText("宿舍网")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "立即联网" })).toBeInTheDocument();
    expect(screen.queryByText("共享凭据")).not.toBeInTheDocument();
  });

  it("runs network login and refreshes the status", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/session") return json({ csrfToken: "x".repeat(32) });
      if (input === "/api/network/login" && init?.method === "POST") {
        return json({ success: true, state: "online", environment: "campus", message: "校园网认证成功。" });
      }
      return json({ configured: true, state: "captive", environment: "campus", ssid: "bjut_wifi" });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ToastProvider><NetworkPage /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "立即联网" }));

    expect(await screen.findByText("校园网认证成功。")).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/network/login",
      expect.objectContaining({ method: "POST" }),
    ));
  });

  it("does not continuously launch expensive system checks while offline", async () => {
    vi.useFakeTimers();
    let requests = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      requests += 1;
      return json({ configured: true, state: "captive", environment: "campus", ssid: "bjut_wifi" });
    }));

    render(<ToastProvider><NetworkPage /></ToastProvider>);
    await act(async () => {});
    expect(screen.getByText("等待认证")).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(requests).toBe(1);
  });
});
