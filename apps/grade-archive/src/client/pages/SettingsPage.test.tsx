import { ToastProvider } from "../components/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsPage } from "./SettingsPage";

function renderPage() {
  return render(<ToastProvider><SettingsPage /></ToastProvider>);
}

describe("SettingsPage", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("never renders the stored password", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      username: "student",
      hasPassword: true,
      syncTime: "08:30",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
      weightedOnly: false,
      localDomain: "bjut.com",
    }), { status: 200, headers: { "content-type": "application/json" } })));

    renderPage();

    await act(async () => {});
    expect(screen.getByLabelText("教务账号")).toHaveValue("student");
    expect(screen.getByLabelText("教务密码")).toHaveValue("");
    expect(screen.queryByDisplayValue("secret")).not.toBeInTheDocument();
  });

  it("preserves password drafts across refreshes and saves only on explicit submission", async () => {
    vi.useFakeTimers();
    let savedBody: unknown = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings") return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "f".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/credentials" && init?.method === "PUT") {
        savedBody = JSON.parse(String(init.body));
        return new Response(null, { status: 204 });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();

    await act(async () => {});
    expect(screen.getByLabelText("教务账号")).toHaveValue("student");
    fireEvent.change(screen.getByLabelText("教务密码"), { target: { value: "secret" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(savedBody).toBeNull();
    const passwordInput = screen.getByLabelText("教务密码");
    passwordInput.focus();
    await act(async () => { window.dispatchEvent(new Event("bjut:refresh")); });
    expect(screen.getByLabelText("教务密码")).toBe(passwordInput);
    expect(passwordInput).toHaveFocus();
    expect(passwordInput).toHaveValue("secret");
    fireEvent.click(screen.getByRole("button", { name: "显示密码" }));
    expect(passwordInput).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "保存凭据" }));
    await act(async () => {});
    expect(savedBody).toEqual({ username: "student", password: "secret" });
    expect(screen.getByRole("button", { name: "保存凭据" })).toBeDisabled();
    expect(screen.getByLabelText("教务密码")).toHaveValue("");
    expect(screen.getByText("教务凭据已保存")).toBeInTheDocument();
    expect(document.querySelector(".settings-stack > .success-banner")).not.toBeInTheDocument();
  });

  it("saves the weighted-only switch immediately", async () => {
    let savedBody: unknown = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings" && init?.method === undefined) return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "7".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/weighted-only" && init?.method === "PATCH") {
        savedBody = JSON.parse(String(init.body));
        return new Response(null, { status: 204 });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();

    await waitFor(() => expect(screen.getByLabelText("只看计入最终加权")).not.toBeChecked());
    fireEvent.click(screen.getByLabelText("只看计入最终加权"));

    await waitFor(() => expect(savedBody).toMatchObject({ weightedOnly: true }));
    expect(await screen.findByText("已只显示最终加权课程")).toBeInTheDocument();
  });

  it("automatically saves sync settings after changes settle", async () => {
    vi.useFakeTimers();
    let savedBody: unknown = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings" && init?.method === undefined) return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "8".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/sync" && init?.method === "PATCH") {
        savedBody = JSON.parse(String(init.body));
        return new Response(null, { status: 204 });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();

    await act(async () => {});
    fireEvent.change(screen.getByLabelText("每日同步时间"), { target: { value: "07:40" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(savedBody).toEqual({ syncTime: "07:40", baseUrl: "https://jwglxt.bjut.edu.cn/" });
    expect(screen.queryByRole("button", { name: "保存设置" })).not.toBeInTheDocument();
  });

  it("saves the local domain and restarts the installed service", async () => {
    vi.useFakeTimers();
    let savedBody: unknown = null;
    let restarted = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings" && init?.method === undefined) return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "9".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/local-domain" && init?.method === "PATCH") {
        savedBody = JSON.parse(String(init.body));
        return new Response(null, { status: 204 });
      }
      if (path === "/api/settings/restart" && init?.method === "POST") {
        restarted = true;
        return new Response(JSON.stringify({ localDomain: "grades.bjut.local", url: "http://grades.bjut.local" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();
    await act(async () => {});
    expect(screen.getByLabelText("本地域名")).toHaveValue("bjut.com");
    fireEvent.change(screen.getByLabelText("本地域名"), { target: { value: "grades.bjut.local" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => {});

    expect(savedBody).toEqual({ localDomain: "grades.bjut.local" });
    const restartButton = screen.getByRole("button", { name: "重启服务" });
    expect(restartButton).not.toBeDisabled();
    fireEvent.click(restartButton);
    await act(async () => {});
    expect(restarted).toBe(true);
    expect(screen.getAllByRole("status").some((status) => status.textContent?.includes("正在打开新地址"))).toBe(true);
  });

  it("locks the domain input while its save request is in flight", async () => {
    vi.useFakeTimers();
    let resolveSave: (() => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings" && init?.method === undefined) return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/local-domain") {
        await new Promise<void>((resolve) => { resolveSave = resolve; });
        return new Response(null, { status: 204 });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();
    await act(async () => {});
    const input = screen.getByLabelText("本地域名");
    fireEvent.change(input, { target: { value: "grades.bjut.local" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });

    expect(input).toBeDisabled();
    await act(async () => { resolveSave?.(); });
    expect(input).not.toBeDisabled();
    expect(input).toHaveValue("grades.bjut.local");
  });

  it("offers the loopback recovery URL when restart fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings" && init?.method === undefined) return new Response(JSON.stringify({
        username: "student",
        hasPassword: false,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/settings/restart") return new Response(JSON.stringify({
        code: "SERVICE_RESTART_UNAVAILABLE",
        message: "无法提交服务重启",
      }), { status: 503, headers: { "content-type": "application/json" } });
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "重启服务" }));

    expect((await screen.findByText("无法提交服务重启")).closest('[role="alert"]')).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "故障恢复" })).toHaveAttribute("href", "http://127.0.0.1:4319/settings");
  });

  it("permits explicit synchronization after the previous authentication attempt failed", async () => {
    const completedRun = {
      id: 15,
      startedAt: "2026-08-31 15:32:24",
      finishedAt: "2026-08-31 15:32:30",
      status: "succeeded",
      fetchedCount: 52,
      insertedCount: 52,
      updatedCount: 0,
      errorCode: null,
      errorMessage: null,
    } as const;
    let syncRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/settings") return new Response(JSON.stringify({
        username: "student",
        hasPassword: true,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        weightedOnly: false,
        localDomain: "bjut.com",
      }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/sync-runs") return new Response(JSON.stringify(syncRequests > 0 ? [completedRun] : [{ ...completedRun, status: "failed", errorCode: "AUTHENTICATION_FAILED" }]), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/session") return new Response(JSON.stringify({ csrfToken: "a".repeat(64) }), { status: 200, headers: { "content-type": "application/json" } });
      if (path === "/api/sync/all" && init?.method === "POST") {
        syncRequests += 1;
        return new Response(JSON.stringify({ id:"run", running:true, current:"课表", total:3, completed:1, failed:[], attention:false, finished:0 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();

    const button = await screen.findByRole("button", { name: "立即同步全部" });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => expect(syncRequests).toBe(1));
    await waitFor(() => expect(button).toBeEnabled());
  });
});
