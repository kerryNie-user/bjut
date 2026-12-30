import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithToast } from "../test-render";
import { NetworkTools } from "./NetworkControls";

vi.mock("../hooks/useNetworkStatus", () => ({
  useNetworkStatus: () => ({ state: { status: "loading" } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("当前弹窗刷新失败后保留完整设备地址，关闭后离线重开只显示脱敏缓存", async () => {
  const mac = "02:00:00:00:01:23";
  const address = "192.0.2.17";
  const ipv6 = "2001:db8:1234:5678:90ab:cdef:1234:5678";
  const since = "2026-12-17 08:10";
  let queries = 0;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
    if (path !== "/api/network/devices") throw new Error("Unexpected request");
    if (++queries > 1) return Response.json({ code: "UNAVAILABLE", message: "暂不可用" }, { status: 502 });
    return Response.json({
      checkedAt: "2026-12-17T08:12:00+08:00",
      devices: [
        { since, mac, address, ipv6, usageMb: 10 },
        { since, mac: null, address: "2001:db8::a", usageMb: null },
      ],
    });
  });

  renderWithToast(<NetworkTools />);
  const open = () => fireEvent.click(screen.getByRole("button", { name: "已登录设备" }));
  open();
  expect(await screen.findByText(mac)).toBeVisible();
  expect(screen.queryByText("已更新设备列表")).toBeNull();
  const storage = JSON.stringify([window.localStorage, window.sessionStorage]);
  expect(storage).toContain("••:••:••:••:01:23");
  expect(storage).toContain("•••.•••.•••.17");
  expect(storage).toContain("••••::••••:000a");
  for (const raw of [mac, address, "2001:db8"]) expect(storage).not.toContain(raw);

  fireEvent.click(screen.getByRole("button", { name: "刷新设备" }));
  const fallback = "刷新失败，显示上次查询结果";
  expect(await screen.findByText(fallback)).toBeVisible();
  for (const raw of [mac, address, ipv6, "2001:db8::a"]) expect(screen.getByText(raw)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  open();
  await waitFor(() => {
    expect(queries).toBe(3);
    expect(screen.getByRole("button", { name: "刷新设备" })).toBeEnabled();
    expect(screen.getByText(fallback)).toBeVisible();
  });
  expect(screen.queryByText(mac)).toBeNull();
  expect(screen.getByText("••:••:••:••:01:23")).toBeVisible();
  expect(screen.getByText("•••.•••.•••.17")).toBeVisible();
});
