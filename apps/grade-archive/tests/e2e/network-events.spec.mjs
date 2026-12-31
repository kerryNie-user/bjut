import { expect, test } from "@playwright/test";
import { networkSite } from "../network-site.mjs";

test("认证还在等待时可切页，校园与宿舍的状态共用一个实时连接", async ({ page }) => {
  const app = await networkSite({
    configured: true, state: "unknown", environment: "campus", ssid: "bjut_wifi", checking: true,
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => {
    errors.push(dialog.type());
    await dialog.dismiss();
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const link = name => page.getByRole("link", { name, exact: true });
  const status = page.getByLabel("网络状态", { exact: true });
  try {
    await app.open(page);
    await expect(page.getByRole("heading", { name: "网络连接", exact: true })).toBeVisible();
    await expect(page.getByText("bjut_wifi", { exact: true }).first()).toBeVisible();
    await expect(button("立即联网")).toBeEnabled();
    await expect.poll(() => app.streams.size).toBe(1);
    app.push({ state: "captive", wifiConnected: true, portalUrl: "http://wlgn.bjut.edu.cn/", authenticating: true });
    await expect(button("正在联网")).toBeDisabled();
    await link("成绩明细").click();
    await expect(page.getByRole("heading", { name: "成绩明细", exact: true })).toBeVisible();
    app.push({ state: "online", verification: "portal", authenticating: false, checking: false });
    await expect(status).toHaveText("校园认证已通过");
    await link("网络").click();
    await expect(page.getByText("已认证", { exact: true })).toBeVisible();

    app.push({ environment: "dorm", ssid: "bjut-sushe-5G-test", portalUrl: "http://10.21.221.98/", state: "captive", authenticating: true });
    await expect(link("10.21.221.98")).toHaveAttribute("href", "http://10.21.221.98/");
    await expect(button("正在联网")).toBeDisabled();
    await expect(status).toHaveText("正在认证");
    app.push({ state: "online", authenticating: false });
    await expect(status).toHaveText("宿舍认证已通过");
    await expect(page.getByText("校园认证已通过", { exact: true })).toHaveCount(0);
    await expect(link("wlgn.bjut.edu.cn")).toHaveCount(0);
    app.push({ environment: "unknown", ssid: "Other Wi-Fi", state: "online", verification: "internet", portalUrl: null });
    await expect(page.getByText("Other Wi-Fi", { exact: true }).first()).toBeVisible();
    await expect(status).toHaveText("已联网");
    expect(app.streams.size).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
    await expect.poll(() => app.streams.size).toBe(0);
  } finally {
    await app.close();
  }
});
