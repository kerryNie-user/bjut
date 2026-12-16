import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/ToastProvider";
import { NetworkPage } from "./NetworkPage";

vi.mock("../api", async importOriginal => ({
  ...await importOriginal<typeof import("../api")>(),
  getNetworkBilling: vi.fn(async () => ({
    checkedAt: "2026-12-16T01:00:00Z", balance: 19.5, source: "my", subscriptions: null,
  })),
}));

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

describe("NetworkPage", () => {
  beforeEach(() => { const target = document.createElement("div"); target.id = "operation-status"; document.body.append(target); });
  afterEach(() => { cleanup(); document.getElementById("operation-status")?.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("shows the exact Wi-Fi name and recognized environment while online", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("已联网")).toBeInTheDocument();
    expect(screen.getByText("bjut-sushe-5G-pFp4")).toBeInTheDocument();
    expect(screen.getByText("尚未核验")).toBeInTheDocument();
    expect(screen.queryByText("未识别")).not.toBeInTheDocument();
  });

  it("checks the balance even if Wi-Fi detection fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: "NETWORK_SERVICE_ERROR", message: "无法读取 Wi-Fi" }, 502)));
    render(<ToastProvider><NetworkPage /></ToastProvider>);
    expect(await screen.findByText("无法检查网络")).toBeVisible();
    expect(await screen.findByText("19.50")).toBeVisible();
  });

  it("shows a detected captive portal with an explicit login control", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "captive", environment: "dorm", ssid: null })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("等待认证")).toBeInTheDocument();
    expect(screen.getByText("需要登录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即联网" })).toBeInTheDocument();
    expect(screen.queryByText("共享凭据")).not.toBeInTheDocument();
  });

  it("shows a verified dorm session and its separate authentication entry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4", portalUrl: "http://10.21.221.98/", verification: "portal" })));

    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("宿舍认证已通过")).toBeInTheDocument();
    expect(screen.getByText("已核验宿舍认证会话")).toBeInTheDocument();
    expect(screen.getByText("已认证", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "10.21.221.98" })).toHaveAttribute("href", "http://10.21.221.98/");
    expect(screen.queryByText("校园认证已通过")).not.toBeInTheDocument();
  });

  it("does not treat a dorm captive portal or Internet access as a verified session", async () => {
    let status = { configured: true, state: "captive", environment: "dorm", ssid: "bjut-sushe-5G-pFp4", portalUrl: "http://10.21.221.98/", verification: "portal" };
    vi.stubGlobal("fetch", vi.fn(async () => json(status)));
    render(<ToastProvider><NetworkPage /></ToastProvider>);

    expect(await screen.findByText("等待认证")).toBeInTheDocument();
    expect(screen.getByText("已识别宿舍认证入口")).toBeInTheDocument();
    expect(screen.queryByText("已核验宿舍认证会话")).not.toBeInTheDocument();

    status = { ...status, state: "online", verification: "internet" };
    fireEvent.click(screen.getByRole("button", { name: "刷新网络状态" }));
    expect(await screen.findByText("已联网")).toBeInTheDocument();
    expect(screen.getByText("已通过互联网连通性检查")).toBeInTheDocument();
    expect(screen.getByText("尚未核验")).toBeInTheDocument();
    expect(screen.queryByText("宿舍认证已通过")).not.toBeInTheDocument();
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

  it("shows automatic authentication and disables duplicate login without prompting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ configured: true, state: "captive", environment: "campus", ssid: "bjut_wifi", authenticating: true })));
    render(<ToastProvider><NetworkPage /></ToastProvider>);
    expect(await screen.findByText("正在认证")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在联网" })).toBeDisabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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


it("keeps the true SSID separate from portal identification", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({configured:true,state:'online',environment:'campus',ssid:null,ssidStatus:'restricted',wifiConnected:true,portalUrl:'http://wlgn.bjut.edu.cn/',verification:'portal'})));
  render(<ToastProvider><NetworkPage /></ToastProvider>);
  expect(await screen.findByText('校园认证已通过')).toBeInTheDocument();
  expect(screen.getByText('系统隐藏了 Wi-Fi 名称')).toBeInTheDocument();
  expect(screen.getByRole('link',{name:'wlgn.bjut.edu.cn'})).toHaveAttribute('href','http://wlgn.bjut.edu.cn/');
  expect(screen.getByText('已连接')).toBeInTheDocument();
  expect(screen.queryByText('bjut_wifi')).not.toBeInTheDocument();
  cleanup();vi.unstubAllGlobals();
});
