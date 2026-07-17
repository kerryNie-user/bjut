import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/ToastProvider";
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
    }), { status: 200, headers: { "content-type": "application/json" } })));

    renderPage();

    await act(async () => {});
    expect(screen.getByLabelText("教务账号")).toHaveValue("student");
    expect(screen.getByLabelText("教务密码")).toHaveValue("");
    expect(screen.queryByDisplayValue("secret")).not.toBeInTheDocument();
  });

  it("automatically saves credentials after values settle", async () => {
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

    expect(savedBody).toEqual({ username: "student", password: "secret" });
    expect(screen.queryByRole("button", { name: "保存凭据" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("教务密码")).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("凭据已保存到 macOS 钥匙串");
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
    expect(await screen.findByRole("status")).toHaveTextContent("已只显示最终加权课程");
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
});
