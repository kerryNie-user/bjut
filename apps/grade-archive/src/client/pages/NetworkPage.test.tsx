import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/ToastProvider";
import { NetworkPage } from "./NetworkPage";

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

describe("NetworkPage", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows the exact Wi-Fi name and recognized environment while online", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("已联网")).toBeInTheDocument();
    expect(screen.getAllByText("bjut-sushe-5G-pFp4")).toHaveLength(2);
    expect(screen.getByText("宿舍网")).toBeInTheDocument();
    expect(screen.queryByText("未识别")).not.toBeInTheDocument();
  });

  it("shows the detected captive portal and logs in from the same page", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/network" && init?.method === undefined) return json({ configured: true, state: "captive", environment: "dorm", ssid: null });
      if (path === "/api/session") return json({ csrfToken: "n".repeat(64) });
      if (path === "/api/network/login" && init?.method === "POST") {
        return json({ success: true, state: "online", environment: "dorm", message: "宿舍网认证成功。" });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("等待认证")).toBeInTheDocument();
    expect(screen.getAllByText("宿舍网")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "登录网络" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("宿舍网认证成功。"));
  });
});
