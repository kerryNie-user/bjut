import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
});

test("views imported history and exposes local workflows", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "成绩总览" })).toBeVisible();
  await expect(page.getByText("最新排名")).not.toBeVisible();

  await page.getByRole("link", { name: "成绩明细" }).click();
  await expect(page.getByRole("button", { name: "立即同步" })).toBeVisible();
  await expect(page.getByText(/\d+ 门课程/)).toBeVisible();

  await page.getByRole("link", { name: "设置" }).click();
  await expect(page.getByLabel("教务密码")).toHaveValue("");
  await expect(page.getByLabel("每日同步时间")).toHaveAttribute("type", "text");
});

test("窄屏下可用键盘打开和关闭学期菜单", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 650 });
  await page.goto("/timetable");
  const term = page.getByRole("combobox", { name: "学期" });
  await term.press("Enter");
  const menu = page.getByRole("listbox", { name: "学期" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(term).toBeFocused();
});

test("展开课程和子文件夹后可从全课待下载定位到原文件", async ({ page }) => {
  await page.route("**/api/learning", route => route.fulfill({ json: {
    libraryId: "test", loggedIn: true, busy: false, job: { state: "idle" },
    courses: [{ id: "a", name: "示例课" }, { id: "b", name: "另一门课" }],
    selectedCourseIds: ["a", "b"],
    checks: { a: { revision: "1", downloaded: 1, missing: 1, unavailable: 0, failed: false } },
  } }));
  await page.route("**/api/learning/materials?*", route => route.fulfill({ json: {
    checkedAt: "2026-12-16T01:00:00Z", folders: [["课件"]],
    files: [
      { key: "1", folders: ["课件"], name: "第1章.pdf", state: "pending" },
      { key: "2", folders: ["课件"], name: "第2章.pdf", state: "downloaded" },
    ],
  } }));
  await page.goto("/learning");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("打开示例课文件夹").click();
  await button("打开文件夹 课件").click();
  const files = page.getByRole("list", { name: "课件" }).getByRole("listitem");
  await expect(files).toHaveCount(2);
  await expect(files.first()).toContainText("第2章.pdf");
  await expect(files.last()).toContainText("待下载");
  await expect(button("打开另一门课文件夹")).toBeVisible();
  await button("收起文件夹 课件").click();
  await expect(files).toHaveCount(0);
  await button("全课待下载 1").click();
  await button("课件").click();
  await expect(files.last()).toBeFocused();
  await expect(button("指定已有文件 第1章.pdf")).toBeVisible();
});

test("MY 邮箱按需展开完整正文、未读筛选和新窗口入口", async ({ page }) => {
  const key = "x".repeat(32);
  const receivedAt = "2026-12-01T08:30:00+08:00";
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 1, mailboxes: [{
      id: "test", address: "student@example.org", unread: 1,
      inbox: { total: 2, messages: [
        { id: "1:abc", subject: "新通知", from: "教务处", receivedAt, unread: true, summary: "请留意新安排" },
        { id: "1:xyz", subject: "旧通知", from: "图书馆", receivedAt, unread: false },
      ] },
    }],
  } }));
  const calls: unknown[] = [];
  const body = "请留意新安排\n" + "课程通知。".repeat(300) + "\n最后一段\n教务处";
  await page.route("**/api/mail/message", route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: body } });
  });
  await page.route("**/api/mail/open", route => route.fulfill({ json: { path: "/api/mail/launch/" + key } }));
  await page.context().route("**/api/mail/launch/" + key, route => route.fulfill({ contentType: "text/html; charset=utf-8", body: "<p>校园邮箱测试入口</p>" }));
  await page.goto("/mail");
  await page.getByRole("button", { name: "未读", exact: true }).click();
  await expect(page.getByText("旧通知")).toHaveCount(0);
  expect(calls).toEqual([]);
  await page.getByRole("button", { name: /新通知/ }).click();
  const article = page.getByRole("article", { name: "邮件正文" });
  await expect(article).toHaveText(body);
  expect(calls).toEqual([{ mailboxId: "test", messageId: "1:abc" }]);
  await page.getByRole("button", { name: /新通知/ }).click();
  await expect(article).toHaveCount(0);
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: /旧通知/ }).click();
  await expect(article).toHaveText(body);
  expect(calls[1]).toEqual({ mailboxId: "test", messageId: "1:xyz" });
  const tabReady = page.waitForEvent("popup");
  await page.getByRole("button", { name: "进入邮箱" }).click();
  const popup = await tabReady;
  await expect(popup.getByText("校园邮箱测试入口")).toBeVisible();
  expect(await popup.evaluate("window.opener === null")).toBe(true);
});

test("手机端流量环显示用量、余额、本月与下月套餐", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route("**/api/network/billing", route => route.fulfill({ json: {
    checkedAt: "2026-12-16T13:01:00+08:00", balance: 0.1234, source: "jfself",
    traffic: { used: "42996 MB", available: "39856 MB" },
    subscriptions: [
      { name: "当前套餐", status: "生效中", period: "12 月", usage: "已用 3 GB · 可用 7 GB" },
      { name: "次月套餐", status: "已预约", period: "2027-01-01 起生效" },
    ],
  } }));
  await page.goto("/network");
  await expect(page.getByText(/0\.1234/)).toBeVisible();
  const panel = page.getByRole("region", { name: "网费与订阅" });
  await expect(panel.locator(".billing-usage")).toHaveText(/已用\s*42996 MB\s*可用\s*39856 MB/);
  await expect(panel.locator(".billing-plans")).toHaveText(/本月\s*当前套餐\s*下月\s*次月套餐/);
  await expect(panel.getByRole("link", { name: "自助服务" })).toBeVisible();
  await expect(panel).not.toContainText(/生效中|已预约|计费周期|起生效|上次查询|资费/);
  expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(320);
});
