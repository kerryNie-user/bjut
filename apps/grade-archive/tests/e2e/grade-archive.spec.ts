import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/settings", route => route.fulfill({ json: {
    username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
    localDomain: "bjut.com", weightedOnly: false,
  } }));
});

test("首次连接先展示引导，失败可重试，完成后重开跳过引导", async ({ page }) => {
  await page.unroute("**/api/settings");
  const writes: string[] = [];
  page.on("request", request => { if (request.method() !== "GET") writes.push(new URL(request.url()).pathname); });
  let attempts = 0;
  await page.route("**/api/setup", async route => {
    expect(route.request().postDataJSON()).toEqual({ username: "student", password: "fixture-password" });
    expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
    if (++attempts === 1) return route.fulfill({ status: 401, json: { code: "AUTHENTICATION_FAILED", message: "密码不正确" } });
    await route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "连接教务管理系统" })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  expect(writes).toEqual([]);
  const submit = page.getByRole("button", { name: "连接并同步" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("教务账号").fill(" student ");
  const password = page.getByLabel("教务密码");
  await expect(password).toHaveAttribute("type", "password");
  await password.fill("fixture-password");
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("密码不正确");
  await expect(password).toHaveValue("");
  await password.fill("fixture-password");
  await password.press("Enter");
  const guide = page.getByRole("dialog", { name: "使用引导" });
  await expect(guide).toContainText("账号与密码");
  await guide.getByRole("button", { name: "跳过" }).click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("fixture-password");
  await page.route("**/api/settings", route => route.fulfill({ json: {
    username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
    localDomain: "bjut.com", weightedOnly: false,
  } }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(guide).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("首次读取账号缓慢时不提前启动后台请求，可手动进入首页", async ({ page }) => {
  const paths: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) paths.push(pathname);
  });
  // Keep the first request pending until the user cancels it in the page.
  await page.route("**/api/settings", () => {}, { times: 1 });
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/");
  const skip = page.getByRole("button", { name: "先进入首页" });
  await expect(skip).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  expect(paths).toEqual(["/api/settings"]);
  await skip.click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
});

test("views grade history and exposes local workflows", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(page.getByText("最新排名")).not.toBeVisible();

  await page.getByRole("link", { name: "成绩明细" }).click();
  await expect(page.getByRole("button", { name: "立即同步" })).toBeVisible();
  await expect(page.getByText(/\d+ 门课程/)).toBeVisible();

  await page.getByRole("link", { name: "设置" }).click();
  const accounts = page.locator(".settings-accounts");
  await expect(accounts).toHaveJSProperty("open", false);
  await expect(page.locator(".account-form:visible")).toHaveCount(0);
  await expect(page.getByLabel("资料下载目录")).toBeVisible();
  await accounts.locator("summary").click();
  await expect(page.locator(".account-form:visible")).toHaveCount(4);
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
  await button("资料 / 课件").click();
  await expect(files.last()).toBeFocused();
  await expect(button("指定已有文件 第1章.pdf")).toBeVisible();
});

test("MY 邮箱按需展开完整正文、未读筛选和新窗口入口", { tag: "@mail-popup" }, async ({ page }) => {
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
    return route.fulfill({ json: { text: body, readSynced: true } });
  });
  await page.route("**/api/mail/open", route => route.fulfill({ json: { path: "/api/mail/launch/" + key } }));
  await page.context().route("**/api/mail/launch/" + key, route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><meta charset="utf-8"><p>校园邮箱测试入口</p>',
  }));
  await page.goto("/mail");
  await page.getByRole("button", { name: "未读", exact: true }).click();
  await expect(page.getByText("旧通知")).toHaveCount(0);
  expect(calls).toEqual([]);
  await page.getByRole("button", { name: /新通知/ }).click();
  const article = page.getByRole("article", { name: "邮件正文" });
  await expect(article).toHaveText(body);
  await expect(page.locator(".campus-metric strong")).toHaveText("0封");
  const envelope = page.locator(".campus-metric .icon-tile > svg");
  await expect(envelope).toHaveClass(/lucide-mail-open/);
  await expect(envelope).toHaveCSS("border-radius", "0px");
  await expect(envelope).toHaveCSS("overflow", "visible");
  await expect(envelope).toHaveCSS("width", "26px");
  await expect(page.getByRole("img", { name: "已读" })).toBeVisible();
  expect(calls).toEqual([{ mailboxId: "test", messageId: "1:abc" }]);
  await page.getByRole("button", { name: /新通知/ }).click();
  await expect(article).toHaveCount(0);
  await expect(page.getByText("新通知")).toHaveCount(0);
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByRole("button", { name: /旧通知/ }).click();
  await expect(article).toHaveText(body);
  expect(calls[1]).toEqual({ mailboxId: "test", messageId: "1:xyz" });
  await page.getByRole("button", { name: "未读", exact: true }).click();
  await expect(page.getByText("旧通知")).toHaveCount(0);
  await expect(article).toHaveCount(0);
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

test("测试成绩区分空白和零分，刷新后恢复，重置回到实际加权", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 830 });
  const termCode = "2026-2027-1";
  const courses = [{
    id: "test-1", name: "计算方法", termCode, termName: termCode, credits: 2, scoreNumeric: 90,
    scoreText: "90", externalId: null, courseCode: null, category: null, source: "jwgl",
    inclusionStatus: "included", inclusionSource: "rule",
  }];
  let draft = { plans: [{ id: "plan-1", name: "程序设计", termCode, credits: 3 }], scores: {} };
  await page.route("**/api/grade-trial", async route => {
    if (route.request().method() === "PUT") {
      draft = route.request().postDataJSON().draft;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { courses, draft, owner: "test" } });
  });
  await page.goto("/courses");
  await page.getByRole("button", { name: "测试成绩" }).click();
  const results = page.locator(".trial-stats dd");
  const input = page.getByLabel("程序设计测试分");
  await expect(results).toHaveText(["90.0000", "90.0000", "0.0000", "2"]);
  await expect(page.locator('[data-view="trial"]')).toHaveAttribute("data-phase", "current");
  const before = await input.boundingBox();
  await input.fill("101");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  expect((await input.boundingBox())?.y).toBe(before?.y);
  await input.fill("0");
  await expect(results).toHaveText(["90.0000", "36.0000", "-54.0000", "5"]);
  await input.fill("100");
  await expect(results).toHaveText(["90.0000", "96.0000", "+6.0000", "5"]);
  await expect.poll(() => draft.scores).toEqual({ "plan-1": 100 });
  await page.reload();
  await expect(input).toHaveValue("100");
  await input.fill("");
  await expect(results).toHaveText(["90.0000", "90.0000", "0.0000", "2"]);
  await page.getByLabel("计算方法测试分").fill("");
  await expect(results).toHaveText(["90.0000", "—", "—", "0"]);
  await page.getByRole("button", { name: "重置分数" }).click();
  await expect(results).toHaveText(["90.0000", "90.0000", "0.0000", "2"]);
});

test("设置中的并发默认跟随选课数，可跨刷新保存上限并切回自动", async ({ page }) => {
  let concurrency: number | "auto" = "auto";
  const courses = Array.from({ length: 8 }, (_, i) => ({ id: String(i), name: "课程" + i }));
  await page.route("**/api/learning", route => route.fulfill({ json: {
    loggedIn: true, busy: false, job: { state: "idle" }, libraryId: "demo", courses,
    selectedCourseIds: courses.map(course => course.id), preferences: { scope: "all", concurrency },
  } }));
  await page.route("**/api/learning/preferences", route => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({ libraryId: "demo", concurrency: body.concurrency });
    concurrency = body.concurrency;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  const count = page.getByRole("combobox", { name: "并发查询数量" });
  await expect(count).toHaveText("跟随选课数（8 门）");
  await count.click();
  await page.getByRole("option", { name: "最多 7 门" }).click();
  await expect(count).toHaveText("最多 7 门");
  expect(concurrency).toBe(7);
  await page.reload();
  await expect(count).toHaveText("最多 7 门");
  await count.click();
  await page.getByRole("option", { name: /跟随选课数/ }).click();
  await expect(count).toHaveText("跟随选课数（8 门）");
  expect(concurrency).toBe("auto");
});

test("学习通跨刷新记住下载范围和勾选，只提交所选文件", async ({ page }) => {
  await page.route("**/api/learning", route => route.fulfill({ json: {
    loggedIn: true, busy: false, job: { state: "idle" }, libraryId: "demo", courses: [{ id: "a", name: "示例课" }],
    selectedCourseIds: ["a"], checks: { "a:homework": { revision: "1", missing: 2, unavailable: 0, downloaded: 0 },
      "a:chapters": { revision: "2", missing: 2, unavailable: 0, downloaded: 0 } },
  } }));
  await page.route("**/api/learning/materials?*", route => route.fulfill({ json: {
    checkedAt: "2026-12-16T01:00:00Z", folders: [["作业"], ["章节", "1 概述"]],
    files: ["题目.txt","读物.pdf","正文.txt","课件.ppt"].map((name, index) => ({
      name, key: String(index), state: "pending", folders: index < 2 ? ["作业"] : ["章节", "1 概述"],
    })),
  } }));
  await page.route("**/api/learning/preferences", route => route.fulfill({ json: { ok: true } }));
  const requests: unknown[] = [];
  await page.route("**/api/learning/download", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/learning");
  const option = (name: string) => page.getByRole("checkbox", { name, exact: true });
  const content = button("查询与下载内容");
  const picker = button("选择在学课程");
  await expect(picker).toBeVisible();
  await expect(picker).toHaveCSS("padding-inline-start", /^(1[2-9]|[2-9]\d)px$/);
  await expect(picker).toHaveCSS("padding-inline-end", /^(1[2-9]|[2-9]\d)px$/);
  await expect(option("资料")).toHaveCount(0);
  await content.click();
  await option("资料").uncheck();
  await expect(button("下载在学课程")).toBeDisabled();
  await option("作业").check();
  await option("章节").check();
  await expect(content).toHaveText("作业、章节");
  await content.click();
  await expect(content).toHaveAttribute("aria-expanded", "false");
  const count = page.getByRole("combobox", { name: "并发查询数量" });
  await expect(count).toHaveCount(0);
  await button("打开示例课文件夹").click();
  await button("打开文件夹 作业").click();
  await page.getByLabel("选择 题目.txt").check();
  await option("选择文件夹 章节").check();
  await button("打开文件夹 章节").click();
  await button("打开文件夹 1 概述").click();
  await option("选择 正文.txt").uncheck();
  await expect(option("选择文件夹 章节")).toHaveJSProperty("indeterminate", true);
  await page.reload();
  await expect(count).toHaveCount(0);
  await expect(content).toHaveText("作业、章节");
  await content.click();
  await expect(option("作业")).toBeChecked();
  await expect(option("章节")).toBeChecked();
  await expect(option("资料")).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(content).toHaveAttribute("aria-expanded", "false");
  await expect(option("选择 课件.ppt")).toBeChecked();
  await expect(option("选择 正文.txt")).not.toBeChecked();
  await expect(page.getByLabel("选择 题目.txt")).toBeChecked();
  await button("下载所选 (2)").click();
  await expect.poll(() => requests.length).toBe(1);
  const [download] = requests as { itemKeys: string[] }[];
  expect({ ...download, itemKeys: download!.itemKeys.toSorted() }).toEqual({
    scope: "homework-chapters", itemKeys: ["0", "3"], courseIds: ["a"], libraryId: "demo",
  });
});

test("总览准备期间圆环不会提前出现在旧页面上", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/assets/GradeTrend*.js", async route => {
    await pending;
    await route.continue();
  });
  await page.route("**/api/dashboard", route => route.fulfill({ json: {
    weightedOnly: true, weightedAverage: 82, includedCredits: 5, weightedPoints: 410, pendingCount: 0,
    completedCourseCount: 2, totalCourseCount: 2, semesters: [],
  } }));
  // Pin the 120 ms preparation window while checking the still-hidden destination.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.goto("/courses");
  await page.getByRole("heading", { name: "成绩明细" }).waitFor();
  await page.clock.pauseAt(now + 60_000);
  await page.getByRole("link", { name: "总览" }).click();
  const ring = page.locator(".score-dial circle");
  const score = page.locator(".score-face strong");
  try {
    await expect(ring).toHaveAttribute("stroke-dasharray", "82 100");
    await expect(page.locator('.view-layer[data-view="/"]')).toHaveAttribute("data-phase", "preparing");
    await expect(page.getByRole("heading", { name: "成绩明细" })).toBeVisible();
    await expect(ring).toHaveCSS("visibility", "hidden");
    await expect(score).toBeHidden();
  } finally {
    release();
    await page.clock.resume();
  }
  await expect(ring).toBeVisible();
  await expect(score).toBeVisible();
  await expect(score).toHaveText("82.00");
});

test("学期加权与按学分累计值分开，断网刷新保留上次的数字", async ({ page }) => {
  let offline = false;
  const semester = (termCode: string, credits: number, score: number) => ({
    termCode, termName: termCode, includedCredits: credits, weightedPoints: credits * score,
    weightedAverage: score, completedCourseCount: 1, totalCourseCount: 1, pendingCount: 0,
  });
  await page.route("**/api/dashboard", route => offline ? route.abort() : route.fulfill({ json: {
    weightedOnly: true, weightedAverage: 82, includedCredits: 5, weightedPoints: 410, pendingCount: 0,
    completedCourseCount: 2, totalCourseCount: 2,
    semesters: [semester("2025-2026-1", 4, 80), semester("2025-2026-2", 1, 90)],
  } }));
  await page.goto("/");
  const score = page.locator(".score-face strong");
  await expect(score).toHaveText("82.00");
  await expect(page.locator(".dashboard-stats dd")).toHaveText(["5", "2 门"]);
  await expect(page.locator(".chart-area circle")).toHaveCount(2);
  await expect(page.locator(".chart-area .recharts-bar-rectangle")).toHaveCount(2);
  const lastPoint = page.locator(".chart-area circle").last();
  await expect(lastPoint).toBeVisible();
  await lastPoint.hover();
  const tooltip = page.locator(".recharts-tooltip-wrapper");
  await expect(tooltip).toContainText(/本学期\s*:\s*90\.00/);
  await expect(tooltip).toContainText(/累计至本学期\s*:\s*82\.00/);
  await page.mouse.move(0, 0);
  offline = true;
  await page.evaluate("sessionStorage.clear()");
  await page.reload();
  await expect(score).toHaveText("82.00");
  await expect(page.locator(".recharts-line-curve")).toHaveCount(1);
});

test("设置在滚动时保持栏位对齐，旧值恢复和后台更新不会触发保存", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 540 });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/api/settings/")) writes.push(request.url());
  });
  const settings = { username: "test", hasPassword: true, weightedOnly: true, syncTime: "06:40",
    localDomain: "school.local", baseUrl: "https://example.org/" };
  await page.route("**/api/settings", route => route.fulfill({ json: settings }));
  await page.goto("/settings");
  const time = page.getByLabel("每日同步时间");
  await expect(time).toHaveValue("06:40");
  settings.syncTime = "07:10";
  await page.reload();
  await expect(time).toHaveValue("07:10");
  const leftEdges = async (selector: string) => Promise.all(
    (await page.locator(selector).all()).map(async item => (await item.boundingBox())!.x)
  );
  const positions = async () => ({
    title: await page.locator(".topbar h2").boundingBox(),
    sidebar: await page.locator(".brand").boundingBox(),
    icons: await leftEdges(".settings-heading > .icon-tile svg:visible"),
    actions: await leftEdges(".settings-form > button:visible"),
  });
  const folded = await positions();
  expect(folded.actions).toHaveLength(3);
  expect(folded.icons.length).toBeGreaterThanOrEqual(7);
  expect(new Set(folded.icons).size).toBe(1);
  expect(new Set(folded.actions).size).toBe(1);
  await page.locator(".settings-accounts summary").click();
  await expect(page.locator(".account-form:visible")).toHaveCount(4);
  const before = await positions();
  expect(before.actions).toHaveLength(7);
  expect(before.icons).toHaveLength(folded.icons.length + 4);
  expect(new Set(before.icons)).toEqual(new Set(folded.icons));
  expect(new Set(before.actions)).toEqual(new Set(folded.actions));
  const restart = page.getByRole("button", { name: "重启服务" });
  await expect(restart).not.toBeInViewport();
  await restart.scrollIntoViewIfNeeded();
  await expect(restart).toBeInViewport();
  expect(await positions()).toEqual(before);
  await page.waitForTimeout(700);
  expect(writes).toEqual([]);
});

test("按钮悬停浮起、按下凹进、移开复原，减少动态效果时停用过渡", async ({ page }) => {
  await page.goto("/courses");
  const button = page.getByRole("button", { name: "测试成绩", exact: true });
  await expect(button).toBeEnabled();
  const box = await button.boundingBox();
  const shadow = () => button.evaluate(node => {
    const browser = globalThis as typeof globalThis & { getComputedStyle(el: unknown): {boxShadow: string} };
    return browser.getComputedStyle(node).boxShadow;
  });
  const initial = await shadow();
  expect(initial).toContain("rgb");
  await button.hover();
  await expect.poll(shadow).not.toBe(initial);
  await page.waitForTimeout(340);
  const raised = await shadow();
  await page.mouse.down();
  await expect.poll(shadow).not.toBe(raised);
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect.poll(shadow).toBe(initial);
  expect(await button.boundingBox()).toEqual(box);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(button).toHaveCSS("transition-duration", "0s");
});

test("首次取数慢时仍能切换并输入，侧栏静止，连点和后退只留下目标页面", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/settings", async route => {
    await pending;
    await route.fulfill({ json: { username: "test", hasPassword: true, weightedOnly: true,
      localDomain: "school.local", baseUrl: "https://example.org/", syncTime: "08:30" } });
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/courses");
  const previous = page.getByRole("button", { name: "测试成绩" });
  await expect(previous).toBeVisible();
  const sidebar = page.locator(".sidebar");
  const before = await sidebar.boundingBox();
  const layers = page.locator("main > .view-stack > .view-layer");
  const phase = (name: string) => page.locator('main > .view-stack > [data-phase="' + name + '"]');
  const navigate = (name: string) => page.getByRole("link", { name, exact: true }).click();
  // Record the DOM change in the page itself. By the time a slow browser replies
  // to the test runner the outgoing layer may already have finished its animation.
  await page.evaluate(`(() => {
    const stack = document.querySelector("main > .view-stack");
    const observer = new MutationObserver(() => {
      const entering = stack.querySelector(':scope > [data-phase="entering"]');
      if (!entering) return;
      window.settingsTransition = {
        view: entering.dataset.view,
        inert: stack.querySelector(':scope > [data-phase="leaving"]')?.getAttribute("inert"),
      };
      observer.disconnect();
    });
    observer.observe(stack, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-phase"] });
  })()`);
  const request = page.waitForRequest("**/api/settings");
  await navigate("设置");
  await request;
  try {
    await expect.poll(() => page.evaluate("window.settingsTransition"), { timeout: 800 })
      .toEqual({ view: "/settings", inert: "" });
    await expect(phase("current")).toHaveAttribute("data-view", "/settings");
    await expect(previous).not.toBeVisible();
    await page.getByText("账号与密码", { exact: true }).click();
    await page.getByLabel("MY 账号", { exact: true }).fill("editing");
    await expect(page.locator("#software-updates")).not.toHaveAttribute("inert", "");
    expect(await sidebar.boundingBox()).toEqual(before);
  } finally { release(); }
  await expect(page.getByLabel("教务账号", { exact: true })).toHaveValue("test");
  await expect(page.getByLabel("MY 账号", { exact: true })).toHaveValue("editing");
  await navigate("成绩明细");
  await navigate("设置");
  await navigate("课表");
  await expect(phase("current")).toHaveAttribute("data-view", "/timetable");
  await expect(layers).toHaveCount(1);
  expect(await sidebar.boundingBox()).toEqual(before);
  await page.goBack();
  await expect(phase("current")).toHaveAttribute("data-view", "/settings");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await navigate("成绩明细");
  await expect(phase("current")).toHaveAttribute("data-view", "/courses");
  await expect(layers).toHaveCount(1);
  expect(await sidebar.boundingBox()).toEqual(before);
});

test("重新打开后直接恢复上次页面，第一次导航和回到总览都生效", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "设置" })).toBeVisible();
  let dashboards = 0;
  page.on("request", request => { if (request.url().endsWith("/api/dashboard")) dashboards++; });
  await page.goto("/");
  await expect(page).toHaveURL(/\/settings$/);
  const active = page.locator('main > .view-stack > [data-phase="current"]');
  await expect(active).toHaveAttribute("data-view", "/settings");
  expect(dashboards).toBe(0);
  await page.getByRole("link", { name: "成绩明细" }).click();
  await expect(active).toHaveAttribute("data-view", "/courses");
  await page.getByRole("link", { name: "总览", exact: true }).click();
  await expect(active).toHaveAttribute("data-view", "/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
});

test("课表合并每两节的起止时间，单节课和跨组连堂仍按实际节次排列", async ({ page }) => {
  const term = { code: "2026-2027-2", year: 2026, semester: 2, startDate: null, maxWeek: 16 };
  const periods = [
    ["08:00", "08:45"], ["08:50", "09:35"], ["09:55", "10:40"],
    ["10:45", "11:30"], ["13:30", "14:15"],
  ].map(([startTime, endTime], i) => ({ campusId: "1", period: i + 1, startTime, endTime }));
  const lesson = {
    teacher: "教师", courseCode: "", location: "教室", campusId: "1", campus: "本部",
    weeks: [1], weekText: "1周", note: "", startPeriod: 1,
  };
  const lessons = [
    { ...lesson, key: "a", name: "单节课", day: 1, endPeriod: 1 },
    { ...lesson, key: "b", name: "连堂课", day: 2, endPeriod: 4 },
  ];
  const revision = { id: 1, termCode: term.code, observedAt: "2026-12-27T04:30:00Z", lessonCount: 2, added: 2, removed: 0 };
  await page.route("**/api/timetable**", route => route.fulfill({ json: {
    currentTerm: term.code, terms: [{ ...term, checkedAt: revision.observedAt }],
    snapshot: { term, revision, periods, lessons }, revisions: [revision],
  } }));
  await page.goto("/timetable");
  const axis = page.locator(".tt-period");
  await expect(axis.locator("b")).toHaveText(["1–2", "3–4", "5"]);
  await expect(axis.first().locator("small")).toHaveText("08:00 09:35", { useInnerText: true });
  const single = page.locator(".tt-desktop button.tt-lesson").filter({ hasText: "单节课" });
  const block = page.locator(".tt-desktop button.tt-lesson").filter({ hasText: "连堂课" });
  await expect(page.locator(".tt-desktop .tt-lesson-period")).toHaveCount(0);
  await expect(single).toHaveAccessibleName("单节课，1 节 08:00–08:45");
  await expect(block).toHaveAccessibleName("连堂课，1–4 节 08:00–11:30");
  await expect(single).toHaveCSS("grid-row", "1 / 2");
  await expect(block).toHaveCSS("grid-row", "1 / 5");
  const first = (await axis.first().boundingBox())!;
  const last = (await axis.last().boundingBox())!;
  const span = (await block.boundingBox())!;
  expect((await single.boundingBox())!.height).toBeLessThan(first.height);
  expect(Math.abs(span.y - first.y)).toBeLessThan(8);
  expect(Math.abs(span.y + span.height - last.y)).toBeLessThan(8);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("tab", { name: "周二" }).click();
  await expect(page.locator(".tt-lesson .tt-lesson-period")).toHaveCount(0);
  await expect(page.locator(".tt-agenda .tt-lesson-period")).toHaveText("1–4 节 08:00–11:30");
});

test("第二学期查询结果不稳定时可立即重试，直接链接和缓存都保留正确学期", async ({ page }) => {
  const autumn = "2026-2027-1";
  const spring = "2026-2027-2";
  const checkedAt = "2026-12-27T04:30:00Z";
  const term = (code: string) => ({
    code, year: 2026, semester: code === autumn ? 1 : 2, startDate: null, maxWeek: 16, checkedAt,
  });
  let released = false;
  let synced = false;
  let queries = 0;
  await page.route("**/api/sync-runs", route => route.fulfill({ json: [] }));
  await page.route("**/api/timetable**", async route => {
    const url = new URL(route.request().url());
    const code = url.searchParams.get("term") ?? autumn;
    if (url.pathname.endsWith("/sync")) {
      if (code === spring) {
        queries++;
        if (!released) return route.fulfill({ status: 409, json: {
          code: "TIMETABLE_NOT_OPEN", message: "该学期课表尚未开放查询，请稍后再试。",
        } });
        synced = true;
      }
      return route.fulfill({ json: { termCount: 1, lessonCount: 1 } });
    }
    const revision = { id: 1, termCode: code, observedAt: checkedAt, lessonCount: 1, added: 1, removed: 0 };
    const available = code === autumn || synced;
    return route.fulfill({ json: {
      currentTerm: autumn, terms: synced ? [term(spring), term(autumn)] : [term(autumn)],
      snapshot: available ? { term: term(code), revision, periods: [], lessons: [{
        key: code, name: code === autumn ? "秋季示例课程" : "春季示例课程", teacher: "", courseCode: "",
        location: "", campusId: "", campus: "", day: 1, startPeriod: 1, endPeriod: 2, weeks: [1], weekText: "1周", note: "",
      }] } : null, revisions: available ? [revision] : [],
    } });
  });
  await page.goto("/timetable");
  const menu = page.getByRole("combobox", { name: "学期" });
  const second = async () => {
    await menu.click();
    await page.getByRole("option", { name: "2026-2027 · 第 2 学期" }).click();
  };
  await expect(page.locator(".tt-desktop")).toContainText("秋季示例课程");
  await page.evaluate("sessionStorage.removeItem('bjut:academic-auto-blocked')");
  await second();
  await expect(menu).toContainText("第 2 学期");
  await expect(page.locator(".tt-empty.panel")).toContainText("本次未获取到该学期课表");
  await expect(page.locator(".tt-meta")).not.toContainText("0 条安排");
  await expect(page.locator(".academic-status")).not.toContainText("失败");
  await page.getByRole("button", { name: "今天" }).click();
  await expect(menu).toContainText("第 1 学期");
  await expect(page.locator(".tt-desktop")).toContainText("秋季示例课程");
  await second();
  await expect(page.locator(".tt-empty.panel")).toContainText("本次未获取到该学期课表");
  const retry = page.getByRole("button", { name: "重新查询" });
  await expect(retry).toBeEnabled();
  expect(queries).toBe(2);
  released = true;
  await retry.click();
  await expect(page.locator(".tt-desktop")).toContainText("春季示例课程");
  await expect(page.locator(".tt-empty.panel")).toHaveCount(0);
  expect(queries).toBe(3);
  await expect(page).toHaveURL(/timetable\?term=2026-2027-2$/);
  released = false;
  await page.getByRole("button", { name: "同步课表" }).click();
  await expect(page.locator(".toast.error")).toContainText("课表尚未开放查询");
  await expect(page.locator(".tt-meta")).not.toContainText("显示上次课表");
  await expect(page.locator(".tt-desktop")).toContainText("春季示例课程");
  await page.reload();
  await expect(menu).toContainText("第 2 学期");
  await expect(page.locator(".tt-desktop")).toContainText("春季示例课程");
  await expect(page.getByText(/尚未开放/)).toHaveCount(0);
});

test("排名曲线和明细均截至开学前一学期，离线重开保留筛选和记录", async ({ page }) => {
  const metric = { value: 89.9, majorRank: 7, majorPercent: "7.00%", classRank: 2 };
  const row = {
    termCode: "2025-2026-2", recordedAt: "2026-03-20 12:00:00", majorSize: 100, classSize: 29,
    weighted: metric, average: metric, weightedGpa: { ...metric, value: 3.88, majorRank: 4 }, averageGpa: metric,
  };
  const earlier = { ...row, termCode: "2025-2026-1", recordedAt: "2025-10-08 08:00:00",
    weighted: { ...metric, majorRank: 9 } };
  let offline = false;
  await page.route("**/api/dashboard", route => offline ? route.abort() : route.fulfill({ json: {
    weightedOnly: true, weightedAverage: 89, includedCredits: 2, weightedPoints: 178, pendingCount: 0,
    completedCourseCount: 2, totalCourseCount: 2,
    semesters: [earlier, row].map(({ termCode }, i) => ({
      termCode, termName: termCode, weightedPoints: 88 + i * 2, includedCredits: 1, weightedAverage: 88 + i * 2,
      completedCourseCount: 1, totalCourseCount: 1, pendingCount: 0,
    })),
    rankings: {
      preview: { stale: false, rows: [row, earlier] },
      result: { stale: false, rows: [{ ...row, recordedAt: "2026-03-30 12:00:00" }] },
    },
  } }));
  const choose = async (control: string, name: string) => {
    await page.getByRole("combobox", { name: control }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await page.goto("/");
  const rows = page.locator(".grade-rankings tbody tr");
  const summary = page.getByRole("button", { name: /^专业排名/ });
  await expect(summary).toContainText("7 / 100");
  await expect(page.locator(".grade-rankings")).not.toContainText(/上升|下降|持平|较上次/);
  await expect(summary).not.toContainText(/截至|累计加权|历史明细/);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.hover();
  await expect(summary).not.toHaveCSS("box-shadow", "none");
  const card = (await page.locator(".grade-rankings").boundingBox())!;
  const toggle = (await summary.boundingBox())!;
  expect(toggle.width).toBeCloseTo(card.width, 0);
  expect(toggle.height).toBeCloseTo(card.height, 0);
  expect((await page.locator(".grade-rankings").boundingBox())!.height).toBeLessThan(80);
  await expect(rows.first()).not.toBeVisible();
  await summary.click({ position: { x: 4, y: toggle.height / 2 } });
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(rows.first()).toBeVisible();
  await expect(page.locator(".grade-rankings table")).not.toContainText(/排名百分比|7\.00%/);
  await expect(rows.first().getByRole("cell")).toHaveCount(5);
  await summary.click({ position: { x: toggle.width - 4, y: toggle.height / 2 } });
  await expect(rows.first()).toBeHidden();
  await summary.press("Enter");
  await expect(rows.first()).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(rows.locator("td:first-child")).toHaveText(["2025–2026 秋季", "2024–2025 春季"]);
  const chart = page.locator(".chart-area");
  await expect(page.locator(".legend-rank")).toContainText("专业排名（累计加权，含通识）");
  await expect(chart.locator(".recharts-line-curve")).toHaveCount(2);
  const dots = chart.locator("circle.recharts-line-dot");
  await expect(dots).toHaveCount(4);
  const rankY = async (i: number) => Number(await dots.nth(i).getAttribute("cy"));
  expect(await rankY(3)).toBeLessThan(await rankY(2));
  await dots.last().hover({ force: true });
  const tooltip = chart.locator(".recharts-tooltip-wrapper");
  await expect(tooltip).toContainText("第 7 名");
  await expect(tooltip).toContainText("2026-03-30 统计");
  await expect(tooltip).toContainText("2025 秋");
  await expect(tooltip).toContainText("88.00");
  await dots.nth(1).hover({ force: true });
  await expect(tooltip).toContainText("2026 春");
  await expect(tooltip).toContainText("89.00");
  await expect(tooltip).not.toContainText("专业排名");
  const type = page.getByRole("combobox", { name: "统计类型" });
  await type.click();
  await expect(type).toHaveAttribute("aria-expanded", "true");
  await type.click();
  await expect(type).toHaveAttribute("aria-expanded", "false");
  await choose("截至学期", "2025–2026 秋季");
  await expect(rows).toHaveCount(1);
  await expect(rows.locator("td")).toHaveCount(5);
  await expect(rows).toContainText("7 / 100");
  await expect(rows).toContainText("2 / 29");
  await choose("排名指标", "加权绩点");
  await expect(rows).toContainText("4 / 100");
  await dots.last().hover({ force: true });
  await expect(tooltip).toContainText("第 7 名");
  await choose("统计类型", "结果查询");
  await expect(rows).toContainText("2026-03-30");
  await choose("截至学期", "2025–2026 秋季");
  offline = true;
  await page.setViewportSize({ width: 320, height: 720 });
  await page.reload();
  await expect(rows).toContainText("2026-03-30");
  await expect(rows).toContainText("3.88");
  await expect(rows).not.toContainText("%");
  await summary.click();
  const through = page.getByRole("combobox", { name: "截至学期" });
  await expect(through).toContainText("2025–2026 秋季");
  await expect(page.getByRole("combobox", { name: "统计类型" })).toContainText("结果查询");
  expect(await page.evaluate("document.body.scrollWidth <= window.innerWidth")).toBe(true);
  await page.evaluate(() => localStorage.setItem("bjut:rank:term", JSON.stringify("2025-2026-2")));
  await page.reload();
  await summary.click();
  await expect(through).toContainText("2025–2026 秋季");
  await expect(rows).toContainText("2026-03-30");
});
test("检查、下载与安装可独立操作，刷新后仍能离线安装上次下载的版本", async ({ page }) => {
  const actions: string[] = [];
  const data = { current: "0.3.0", latest: null as string | null, ready: null as string | null,
    size: 10 * 1048576, received: 0, phase: "idle", checkedAt: null as string | null, error: null as string | null };
  await page.route("**/api/updates", route => route.fulfill({ json: data }));
  await page.route("**/api/updates/*", route => {
    const request = route.request();
    expect(request.headers()["x-csrf-token"]).toBeTruthy();
    const action = request.url().split("/").at(-1)!;
    actions.push(action);
    if (action === "check") {
      if (data.ready) data.error = "暂时无法从 GitHub 获取更新";
      else { data.latest = "0.4.0"; data.checkedAt = new Date().toISOString(); }
    } else if (action === "download") {
      data.received = data.size / 2;
      data.phase = "downloading";
    } else if (action === "install") {
      expect(request.postDataJSON()).toEqual({ version: "0.4.0" });
      data.phase = "installing";
    }
    return route.fulfill({ status: 202 });
  });
  await page.goto("/settings");
  const panel = page.locator("#software-updates");
  const check = panel.getByRole("button", { name: "检查更新" });
  const download = panel.getByRole("button", { name: "下载更新" });
  const install = panel.getByRole("button", { name: "安装更新" });
  await expect(panel).toContainText("当前版本 v0.3.0");
  await expect(download).toBeDisabled();
  await expect(install).toBeDisabled();
  await check.click();
  await expect(download).toBeEnabled();
  expect(actions).toEqual(["check"]);
  await download.click();
  await expect(panel).toContainText("50%");
  data.phase = "idle";
  data.ready = data.latest;
  await expect(install).toBeEnabled();
  expect(actions).toEqual(["check", "download"]);
  await page.reload();
  await expect(panel).toContainText("已下载 v0.4.0");
  await check.click();
  await expect(page.locator(".toast-region")).toContainText("暂时无法从 GitHub");
  await install.click();
  await expect(panel).toContainText("正在安装 v0.4.0");
  expect(actions).toEqual(["check", "download", "check", "install"]);
  data.current = "0.4.0";
  data.phase = "idle"; data.ready = null; data.latest = null; data.error = null;
  await expect(panel).toContainText("当前版本 v0.4.0");
  await expect(install).toBeDisabled();
});

test("更新简介、旧版下载与二次确认回退不影响待安装的新版", async ({ page }) => {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const actions: unknown[] = [];
  const data = {
    current: "0.7.0", latest: "0.8.0", ready: "0.8.0", summary: "新版增加了课表筛选。",
    size: 80, received: 0, phase: "idle", checkedAt: null, error: null,
    rollbackReady: null as string | null, rollbackTarget: null as string | null, rollbackSize: 20,
  };
  await page.route("**/api/updates", r => r.fulfill({ json: data }));
  await page.route("**/api/updates/rollback/*", r => {
    const req = r.request();
    expect(req.headers()["x-csrf-token"]).toBeTruthy();
    const action = req.url().split("/").at(-1);
    if (req.postDataJSON().version === "0.5.1") {
      return r.fulfill({ status: 502, json: { code: "UPDATE_NETWORK", message: "无法下载该版本" } });
    }
    actions.push([action, req.postDataJSON()]);
    data.rollbackTarget = "0.6.0";
    data.phase = action === "download" ? "downloading" : "installing";
    data.received = 10;
    return r.fulfill({ status: 202 });
  });
  await page.goto("/settings");
  const panel = page.locator("#software-updates");
  await expect(panel).toContainText(data.summary);
  await button("更新简介与回退").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("当前版本");
  await expect(button("下载 v0.7.0")).toHaveCount(0);
  await button("下载 v0.5.1").click();
  await expect(dialog.getByRole("alert")).toContainText("无法下载该版本");
  await button("下载 v0.6.0").click();
  await expect(dialog).toContainText("50%");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(button("下载 v0.6.1")).toBeDisabled();
  data.rollbackReady = data.rollbackTarget;
  data.rollbackTarget = null;
  data.phase = "idle";
  await expect(button("回退到 v0.6.0")).toBeEnabled();
  await page.reload();
  await expect(panel).toContainText("已下载 v0.8.0");
  await button("更新简介与回退").click();
  await button("回退到 v0.6.0").click();
  await expect(dialog).toContainText("备份本机数据库");
  await expect(dialog).toContainText("共用一套");
  await button("取消").click();
  expect(actions).toEqual([["download", { version: "0.6.0" }]]);
  await button("回退到 v0.6.0").click();
  await button("确认回退").click();
  await expect(panel).toContainText("正在回退到 v0.6.0");
  expect(actions.at(1)).toEqual(["install", { version: "0.6.0", confirm: true }]);
});

test("章节正文就地展开，空目录不显示，窄屏数量和操作不相交", async ({ page }) => {
  const chapter = ["章节", "第一章 课程概览"];
  const folder = [...chapter, "1.1 课程简介"];
  const long = [...chapter, "1.2 本学期需要阅读的参考资料与课程安排".repeat(2)];
  await page.route("**/api/learning", route => route.fulfill({ json: {
    loggedIn: true, busy: false, job: { state: "idle" }, libraryId: "example", courses: [{ id: "a", name: "示例课" }],
    preferences: { scope: "chapters", concurrency: "auto" }, selectedCourseIds: ["a"],
    checks: { "a:chapters": { revision: "1", readings: 3, missing: 14, unavailable: 0, downloaded: 1, failed: false } },
  } }));
  await page.route("**/api/learning/materials?*", route => route.fulfill({ json: {
    checkedAt: "2026-12-16T01:00:00Z", folders: [folder, long, [...folder, "第2页"], [...chapter, "空目录"]],
    readings: [{ key: "intro", folders: folder }, { key: "long", folders: long }, { key: "text", folders: [...chapter, "1.3 目标"] }],
    files: Array.from({ length: 15 }, (_, i) => ({
      name: i ? "文件" + i + ".pdf" : "这是一个较长的附件名称用于验证文件名正常换行.docx",
      key: String(i), state: i === 14 ? "downloaded" : "pending", folders: i < 2 ? folder : long,
    })),
  } }));
  const reads: string[] = [];
  await page.route("**/api/learning/reading", route => {
    const { key } = route.request().postDataJSON();
    reads.push(key);
    return route.fulfill({ json: { text: "第一段\n\n第二段 <b>示例</b>" } });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/learning");
  await button("打开示例课文件夹").click();
  for (const label of folder) await button("打开文件夹 " + label).click();
  await expect(page.getByText(/正文.txt|空目录|第2页|0 个文件/)).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "选择文件夹 1.3 目标" })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "选择文件夹 章节" }).check();
  await expect(button("下载所选 (14)")).toBeEnabled();
  await expect(button("全课待下载 14")).toBeVisible();
  expect(reads).toEqual([]);
  await button("查看正文 1.1 课程简介").click();
  await expect(page.locator(".chapter-copy p")).toContainText("第二段 <b>示例</b>");
  await expect(page.locator(".chapter-copy b")).toHaveCount(0);
  const save = page.waitForEvent("download");
  await button("保存为文本").click();
  expect((await save).suggestedFilename()).toBe("1.1 课程简介.txt");
  await button("收起正文 1.1 课程简介").click();
  await button("查看正文 1.3 目标").click();
  await expect(page.locator(".chapter-copy p")).toBeVisible();
  expect(reads).toEqual(["intro", "text"]);
  const heading = button("收起文件夹 1.1 课程简介");
  await heading.hover();
  await expect(heading).toHaveCSS("box-shadow", "none");
  const label = heading.locator(".material-folder-label");
  await expect(label).not.toHaveCSS("box-shadow", "none");
  await page.mouse.move(2, 2);
  const inset = await page.evaluate<string>("getComputedStyle(document.querySelector('.sidebar [aria-current=page]')).boxShadow");
  await expect(label).toHaveCSS("box-shadow", inset);
  await expect(heading).toHaveCSS("box-shadow", "none");
  for (const width of [1280, 820, 576, 390, 375, 350, 320, 350, 410, 820, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    for (const row of await page.locator(".material-folder-row").all()) {
      const controls = await row.locator(":scope > .material-folder, :scope > .chapter-toggle, :scope > .material-count").all();
      const boxes = await Promise.all(controls.map(async control => (await control.boundingBox())!));
      await expect(controls.at(-1)!).toHaveCSS("padding-right", /^(8|12)px$/);
      const separate = boxes.every((a, i) => boxes.slice(i + 1).every(b =>
        a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));
      expect(separate, "目录按钮与数量间距 " + width).toBe(true);
    }
    expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
  }
});
