import { test, expect, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
// The default macOS WebKit keyboard mode includes buttons and links with Option-Tab.
const nextControl = (browser: string) => browser === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
const stamp = "2026-12-27T04:30:00Z";
const settings = {
  username: "student",
  hasPassword: true,
  syncTime: "08:30",
  baseUrl: "https://jwglxt.bjut.edu.cn/",
  localDomain: "bjut.com",
  weightedOnly: false,
};

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    sessionStorage.setItem("bjut:academic-auto-blocked", "1");
    Object.defineProperty(globalThis, "EventSource", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } });
  });
  await page.route("**/api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const mock: Record<string, unknown> = {
      "/api/session": { csrfToken: "a".repeat(64) },
      "/api/settings": settings,
      "/api/sync-runs": [],
      "/api/network": {
        environment: "unknown",
        ssid: null,
        state: "unknown",
        configured: true,
        checking: false,
      },
      "/api/changes/take": { busy: false, items: [] },
      "/api/learning": { loggedIn: false, libraryId: null, busy: false, courses: [], selectedCourseIds: [] },
      "/api/learning/tasks": { items: [], checkedAt: stamp },
    };
    return r.fulfill({ json: mock[path] ?? {} });
  });
});

test("桌面侧栏随可用高度排布，短窗口无滚动条仍能键盘访问全部导航", async ({ page, browserName }) => {
  await page.goto("/example/enrollment");
  const rail = page.locator(".sidebar");
  const links = rail.getByRole("link");
  await expect(links).toHaveCount(8);
  for (const [width, height] of [[1470, 900], [1470, 792], [1728, 781], [1440, 720],
    [1024, 700], [825, 650], [1440, 604], [1024, 420], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await expect(rail).toHaveCSS("scrollbar-width", "none");
    await expect(rail).toHaveCSS("scrollbar-gutter", "auto");
    const overflow = await rail.evaluate(node => {
      const {scrollHeight, clientHeight} = node as {scrollHeight: number; clientHeight: number};
      return scrollHeight - clientHeight;
    });
    expect(overflow).toBe(0);
    const sidebar = (await rail.boundingBox())!;
    const status = (await rail.getByLabel("教务同步状态").boundingBox())!;
    expect(sidebar.y + sidebar.height - status.y - status.height).toBeGreaterThan(10);
    expect((await links.last().boundingBox())!.height).toBeGreaterThanOrEqual(36);
  }
  await page.setViewportSize({ width: 1024, height: 420 });
  await links.first().focus();
  for (let i = 1; i < 8; i++) {
    await page.keyboard.press(nextControl(browserName));
    await expect(links.nth(i)).toBeFocused();
  }
  await expect(links.last()).toBeInViewport({ratio: .9});
  await expect(rail).toHaveCSS("overflow-y", "auto");
  await rail.getByLabel("教务同步状态").scrollIntoViewIfNeeded();
  await expect(rail.getByLabel("教务同步状态")).toBeInViewport();
  for (const width of [820, 760, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(rail).toHaveCSS("overflow-y", "visible");
    const status = (await rail.locator(".sidebar-status").boundingBox())!;
    expect(status.height).toBeLessThanOrEqual(43);
    await expect(links.last()).toBeInViewport();
  }
  await page.setViewportSize({ width: 480, height: 282 });
  await expect(links.last()).toBeInViewport({ ratio: 1 });
});

test("通知逐个从右向左分配，原有位置保持不变，右边可重用，窄屏留出更多入口", async ({ page }) => {
  await page.goto("/example/timetable");
  await expect(page.locator(".tt-desktop, .tt-mobile").filter({ visible:true }).first()).toBeVisible();
  await expect(page.locator(".toast-region .toast")).toHaveCount(0, {timeout: 8500});
  const lessons = page.locator(".tt-desktop .tt-lesson");
  const notices = page.locator(".toast-region .toast");
  const boxes = async () =>
    Promise.all(
      (await notices.filter({ visible: true }).all()).map(async (node) => {
        const { x, y, width } = (await node.boundingBox())!;
        return { left: x, right: x + width, top: y };
      }),
    );
  await lessons.first().click();
  await expect(notices).toHaveCount(1);
  await page.waitForTimeout(1600);
  await lessons.nth(1).click();
  await lessons.nth(2).click();
  await expect(notices).toHaveCount(3);
  const initial = await boxes();
  expect(initial[0]!.left - initial[1]!.right).toBe(12);
  expect(initial[1]!.left - initial[2]!.right).toBe(12);
  await expect(notices).toHaveCount(2);
  expect(await boxes()).toEqual(initial.slice(1));
  await lessons.first().click();
  await expect(notices).toHaveCount(3);
  const reused = await boxes();
  expect(reused.slice(0, 2)).toEqual(initial.slice(1));
  expect(reused[2]!.right).toBe(initial[0]!.right);
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(notices.filter({ visible: true })).toHaveCount(1);
  const more = button(page, "更多通知（2 条）");
  await expect(more).toHaveText("…");
  const [right] = await boxes();
  const overflow = (await more.boundingBox())!;
  const brand = (await page.locator(".brand").boundingBox())!;
  expect(overflow.y).toEqual(right!.top);
  expect(overflow.x + overflow.width + 12).toBe(right!.left);
  expect(overflow.x).toBeGreaterThan(brand.x + brand.width);
  const label = notices.filter({ visible: true }).locator(".toast-message");
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  const clipped = await label.evaluate((node) => {
    const { scrollWidth, clientWidth } = node as { scrollWidth: number; clientWidth: number };
    return scrollWidth > clientWidth;
  });
  expect(clipped).toBe(true);
});

test("排队的通知拿到空位后才播放文字动画", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/example/timetable");
  await expect(page.locator(".tt-desktop, .tt-mobile").filter({ visible:true }).first()).toBeVisible();
  await expect(page.locator(".toast-region .toast")).toHaveCount(0, {timeout: 8500});
  await page.getByRole("tab", { name: /周一/ }).click();
  for (const course of [1, 4]) await button(page, "复制课程" + course + "上课信息").click();
  const queued = page.getByText("已复制课程4的上课信息", { exact: true });
  await expect(queued).toHaveCSS("animation-name", "none");
  await expect(queued).toBeHidden();
  await expect(queued).toBeVisible({ timeout: 7000 });
  await expect(queued).toHaveCSS("animation-name", "toast-content");
  await expect(queued).toHaveCSS("opacity", "1");
});

test("第二学期开学日期未知也能收起周末，学习通查询和教务失败占不同位置", async ({ page }) => {
  let finished = false;
  const term = { code: "2026-2027-2", year: 2026, semester: 2, startDate: null, maxWeek: 12 };
  const periods = [
    { campusId: "1", period: 1, startTime: "08:00", endTime: "08:45" },
    { campusId: "1", period: 2, startTime: "08:50", endTime: "09:35" },
  ];
  const revision = { id: 1, termCode: term.code, observedAt: stamp, lessonCount: 2, added: 2, removed: 0 };
  const lesson = {
    teacher: "教师1",
    courseCode: "",
    location: "教室1",
    campusId: "1",
    campus: "本部",
    weeks: [1, 2],
    weekText: "1–2周",
    note: "",
    startPeriod: 1,
    endPeriod: 2,
    day: 1,
    name: "课程1",
    key: "1",
  };
  await page.route("**/api/learning", (r) =>
    r.fulfill({
      json: {
        loggedIn: true,
        libraryId: "a",
        busy: false,
        courses: [],
        selectedCourseIds: [],
        job: {
          state: finished ? "idle" : "running",
          phase: "scanning",
          mode: "check",
          totalCourses: 5,
          scannedCourses: 1,
          errors: [],
        },
      },
    }),
  );
  await page.route("**/api/timetable**", (r) =>
    r.request().method() === "GET"
      ? r.fulfill({
          json: {
            currentTerm: term.code,
            terms: [{ ...term, checkedAt: stamp }],
            snapshot: {
              term,
              revision,
              periods,
              lessons: [lesson, { ...lesson, day: 6, key: "2", weeks: [2] }],
            },
            revisions: [revision],
          },
        })
      : r.fulfill({ status: 502, json: { code: "TEMPORARY", message: "教务暂时无法连接" } }),
  );
  await page.goto("/timetable");
  const progress = page.locator(".progress-notice");
  await expect(progress).toContainText("1/5");
  await button(page, "自动收起空周末").click();
  await expect(page.locator(".tt-day")).toHaveCount(5);
  await button(page, "下一周").click();
  await expect(page.locator(".tt-day")).toHaveCount(6);
  await expect(page.locator(".tt-day").last()).toContainText("周六");
  await expect(page.locator(".tt-meta")).not.toContainText(/下一节|考试|条安排|暂无后续/);
  await button(page, "同步课表").click();
  const toast = page.locator(".toast.error");
  await expect(toast).toHaveText("教务暂时无法连接");
  const left = (await toast.boundingBox())!,
    right = (await progress.boundingBox())!;
  expect(left.y).toBe(right.y);
  expect(Math.max(right.x - left.x - left.width, left.x - right.x - right.width)).toBeGreaterThanOrEqual(12);
  finished = true;
  await expect(progress).toHaveCount(0);
  expect(await toast.boundingBox()).toEqual(left);
  await page.reload();
  await expect(button(page, "自动收起空周末")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".tt-day")).toHaveCount(5);
});

test("课表视图和长标题都给通知留出空间，更多列表支持键盘和外部点击", async ({ page }) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.setViewportSize({ width: 1110, height: 750 });
  await page.goto("/example/timetable");
  await expect(page.locator(".tt-desktop, .tt-mobile").filter({ visible:true }).first()).toBeVisible();
  await expect(page.locator(".toast-region .toast")).toHaveCount(0, {timeout: 8500});
  // Keep the four-second dismissal timer independent of the runner’s rendering speed.
  await page.clock.pauseAt(now + 60_000);
  async function navigate(name: string) {
    await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
    // Lazy-loaded pages may schedule their first animation frame after the click has returned.
    await expect.poll(async () => {
      await page.clock.runFor(64);
      return page.locator(".topbar h2").textContent();
    }, { intervals: [100, 200, 300] }).toBe(name);
  }
  const more = page.getByRole("button", { name: /更多通知/ });
  const visible = page.locator(".toast:not([data-queued])");
  const list = page.getByRole("region", { name: "更多通知" });
  await page
    .locator(".tt-desktop .tt-lesson")
    .first()
    .evaluate((el) => {
      for (let i = 0; i < 14; i++) (el as { click: () => void }).click();
    });
  await expect(visible).toHaveCount(2);
  const fixed = await visible.first().boundingBox();
  const views = (await page.locator(".schedule-views").boundingBox())!;
  expect((await more.boundingBox())!.x).toBeGreaterThan(views.x + views.width);
  await navigate("总览");
  await expect(visible).toHaveCount(3);
  expect(await visible.first().boundingBox()).toEqual(fixed);
  await navigate("学习通资料");
  await expect(visible).toHaveCount(2);
  expect(await visible.first().boundingBox()).toEqual(fixed);
  const badge = (await page.locator(".example-badge").boundingBox())!;
  expect((await more.boundingBox())!.x).toBeGreaterThan(badge.x + badge.width);
  await expect(more).toHaveAccessibleName("更多通知（12 条）");
  await more.click();
  await expect(list.locator(".notice-row")).toHaveCount(12);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await more.click();
  await expect(list).toHaveCount(0);
  await more.click();
  await navigate("课表");
  await expect(list).toHaveCount(0);
  await expect(visible).toHaveCount(2);
  await page.setViewportSize({ width: 1280, height: 750 });
  await expect(visible).toHaveCount(3);
  await page.setViewportSize({ width: 320, height: 670 });
  await expect(more).toHaveAccessibleName("更多通知（13 条）");
  await more.click();
  const box = (await list.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await list.locator(".notice-close").first().click();
  await expect(list.locator(".notice-row")).toHaveCount(12);
  await expect(list.locator(".toast-message").first()).toHaveText("已复制课程1的上课信息");
});

test("窄屏学期列表贴边定位，已登录设备显示完整地址并可用键盘关闭", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 360, height: 690 });
  await page.goto("/example/timetable");
  await expect(page.locator(".tt-desktop, .tt-mobile").filter({ visible:true }).first()).toBeVisible();
  await expect(page.locator(".toast-region .toast")).toHaveCount(0, {timeout: 8500});
  const term = page.getByRole("combobox", { name: "学期", exact: true });
  await term.click();
  const panel = page.getByRole("listbox");
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(690);
  await term.click();
  await expect(panel).toHaveCount(0);
  const nav = page.getByRole("navigation");
  await expect(nav.getByRole("link", { name: "校园", exact: true })).toHaveCount(0);
  await nav.getByRole("link", { name: "网络", exact: true }).click();
  await button(page, "已登录设备").click();
  const dialog = page.getByRole("dialog");
  await expect(page.locator(".sheet-title h3")).toBeFocused();
  await expect(dialog).toContainText("02:00:00:00:01:23");
  await expect(dialog).toContainText("192.0.2.17");
  await expect(dialog).toContainText("2001:db8:1234:5678:90ab:cdef:1234:5678");
  const fits = await dialog.evaluate((node) => {
    const box = node as { scrollWidth: number; clientWidth: number };
    return box.scrollWidth <= box.clientWidth;
  });
  expect(fits).toBe(true);
  await page.keyboard.press(nextControl(browserName));
  await expect(button(page, "关闭")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("系统提醒独立设置，拒绝授权保留输入，保存后刷新恢复，仅点击测试时发出测试请求", async ({ page }) => {
  let saved: { lessonMinutes: number | null; examMinutes: number | null; issue: null } = {
    lessonMinutes: null,
    examMinutes: null,
    issue: null,
  };
  let tries = 0,
    tests = 0;
  await page.route("**/api/reminders", (r) => {
    if (r.request().method() === "POST") {
      if (++tries === 1)
        return r.fulfill({
          status: 403,
          json: { code: "NOTIFICATIONS_DENIED", message: "请允许 BJUT 发送通知" },
        });
      saved = { ...r.request().postDataJSON(), issue: null };
    }
    return r.fulfill({ json: saved });
  });
  await page.route("**/api/reminders/test", (r) => {
    tests++;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/settings");
  const lesson = page.getByRole("checkbox", { name: "上课提醒" });
  const exam = page.getByRole("checkbox", { name: "考试提醒" });
  const send = button(page, "测试通知");
  const save = button(page, "保存提醒");
  await expect(lesson).toBeEnabled();
  await expect(lesson).not.toBeChecked();
  await expect(exam).not.toBeChecked();
  await expect(send).toBeDisabled();
  await lesson.check();
  await save.click();
  await expect(page.getByText(/请为上课提醒填写非负整数/)).toBeVisible();
  expect(tries).toBe(0);
  await page.getByLabel("上课提前时间").fill("0");
  await exam.check();
  await page.getByLabel("考试提前时间").fill("2");
  const unit = page.getByRole("combobox", { name: "考试时间单位" });
  await unit.click();
  await page.getByRole("option", { name: "小时" }).click();
  await save.click();
  await expect(page.getByText("请允许 BJUT 发送通知")).toBeVisible();
  await expect(page.getByLabel("考试提前时间")).toHaveValue("2");
  await save.click();
  await expect(send).toBeEnabled();
  expect(saved).toEqual({ lessonMinutes: 0, examMinutes: 120, issue: null });
  await page.reload();
  await expect(lesson).toBeChecked();
  await expect(unit).toHaveText("小时");
  await expect(page.getByLabel("考试提前时间")).toHaveValue("2");
  expect(tests).toBe(0);
  await send.click();
  await expect(page.getByText("测试通知已发送")).toBeVisible();
  expect(tests).toBe(1);
  await lesson.uncheck();
  await save.click();
  await expect(send).toBeEnabled();
  expect(saved.lessonMinutes).toBeNull();
  expect(saved.examMinutes).toBe(120);
});

test("关闭培养方案后正文没有焦点边框，键盘仍能跳转并返回触发按钮", async ({ page }) => {
  await page.goto("/example/courses");
  const main = page.locator("#main-content");
  const plan = button(page, "培养方案");
  await expect(plan).toBeEnabled();
  await expect(main).not.toHaveAttribute("tabindex", "-1");
  for (const mode of ["backdrop", "button", "escape"]) {
    await plan.click();
    await page.getByText("专业选修", { exact: true }).click();
    if (mode === "backdrop") await page.mouse.click(24, 24);
    else if (mode === "button") await button(page, "关闭").click();
    else await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(main).not.toBeFocused();
    await expect(main).toHaveCSS("outline-style", "none");
  }
  const skip = page.getByRole("link", { name: "跳到主要内容" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#page-title")).toBeFocused();
  await plan.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".sheet-title h3")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(plan).toBeFocused();
});

test("手机可在更多通知中展开进度详情，阅读时消息不消失", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await page.route("**/api/learning", (r) =>
    r.fulfill({
      json: {
        loggedIn: true,
        libraryId: "test",
        busy: false,
        courses: [],
        selectedCourseIds: [],
        job: {
          state: "running",
          phase: "scanning",
          mode: "check",
          totalCourses: 16,
          scannedCourses: 6,
          errors: [],
        },
      },
    }),
  );
  await page.route("**/api/timetable**", (r) =>
    r.request().method() === "GET"
      ? r.fulfill({ json: { currentTerm: null, terms: [], snapshot: null, revisions: [] } })
      : r.fulfill({ status: 502, json: { code: "TEMPORARY", message: "教务暂时无法连接" } }),
  );
  await page.goto("/timetable");
  await expect(page.locator(".progress-notice")).toContainText("6/16");
  await button(page, "同步课表").click();
  const more = button(page, "更多通知（1 条）");
  await more.click();
  const detail = button(page, "学习通任务详情");
  await detail.click();
  const panel = page.getByRole("region", { name: "学习通任务信息" });
  await expect(panel).toContainText("已完成 6 / 16");
  const bounds = (await panel.boundingBox())!;
  expect(bounds.width).toBeGreaterThan(230);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
  await page.waitForTimeout(4100);
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(detail).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(page.locator(".notice-more")).toHaveCount(0, { timeout: 6000 });
  await expect(page.locator(".progress-notice")).toContainText("6/16");
});

test("进入设置时静默读取资料，不重复报告上一批同步", async ({ page }) => {
  const gate = delayClassroomRead();
  const reads = new Set<string>();
  for (const path of ["updates", "reminders", "github"]) {
    await page.route("**/api/" + path, async r => {
      reads.add(path);
      await gate.promise;
      return r.fulfill({json: {}});
    });
  }
  await page.route("**/api/sync/status", r => r.fulfill({ json: {
    id: "finished", running: false, total: 3, completed: 3, current: "",
    failed: [], attention: false, finished: Math.floor(Date.now() / 1000),
  }}));
  try {
    await page.goto("/settings");
    await expect.poll(() => reads.size).toBe(3);
    await expect(button(page, "立即同步全部")).toBeVisible();
    await expect(page.locator(".toast.loading, .toast.success, .notice-row.loading")).toHaveCount(0);
  } finally { gate.resolve(); }
});

test("所有网站集中收起，立即同步只启动一次，更新安装用独立开关", async ({ page }) => {
  const status = {
    id: "",
    running: false,
    total: 3,
    completed: 0,
    current: "",
    failed: [] as string[],
    attention: false,
    finished: 0,
  };
  const software = {
    current: "0.5.1",
    checkedAt: stamp,
    phase: "idle",
    latest: null,
    ready: null,
    received: 0,
    size: 0,
    error: null,
    autoInstall: false,
  };
  let started = 0;
  await page.route("**/api/sync/status", (r) => r.fulfill({ json: status }));
  await page.route("**/api/sync/all", (r) => {
    started++;
    Object.assign(status, { id: "run1", running: true, current: "课表", completed: 1 });
    return r.fulfill({ json: status });
  });
  await page.route("**/api/updates**", (r) => {
    if (r.request().url().endsWith("/automatic")) software.autoInstall = r.request().postDataJSON().enabled;
    return r.fulfill({ json: software });
  });
  await page.goto("/settings");
  await expect(page.getByLabel("教务管理系统地址")).toBeHidden();
  await page.getByText("常用网站", { exact: true }).click();
  await expect(page.getByLabel("教务管理系统地址")).toBeVisible();
  await expect(page.locator(".site-directory a")).toHaveCount(8);
  await expect(page.getByRole("link", { name: "查询空闲教室" })).toHaveAttribute("href",
    "https://jwglxt.bjut.edu.cn/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155");
  await page.getByText("常用网站", { exact: true }).click();
  await page.getByRole("checkbox", { name: "自动安装更新" }).check();
  await expect.poll(() => software.autoInstall).toBe(true);
  await button(page, "立即同步全部").click();
  await expect(page.locator(".toast.loading").filter({ hasText: "正在同步课表" })).toBeVisible();
  const toast = page.locator(".toast").filter({ hasText: "正在同步课表" });
  const slot = await toast.getAttribute("data-notice");
  Object.assign(status, {
    running: false,
    completed: 3,
    current: "",
    failed: ["邮箱"],
    finished: Math.floor(Date.now() / 1000),
  });
  await expect(page.locator('.toast.error[data-notice="' + slot + '"]')).toContainText("邮箱未同步，1 小时后重试");
  expect(started).toBe(1);
});

test("许愿先存本机，授权公开提交后断网可重试，只有点赞成功才隐藏按钮", async ({ page }) => {
  const state = {
    login: null as string | null,
    starred: false,
    cli: true,
    pending: [] as Record<string, unknown>[],
    latest: null as number | null,
  };
  const actions: string[] = [];
  let fail = true;
  await page.route("**/api/github**", (r) => {
    const req = r.request();
    if (req.method() === "GET") return r.fulfill({ json: state });
    const op = req.url().split("/").at(-1)!;
    const data = req.postDataJSON();
    expect(data.confirm).toBe(true);
    actions.push(op);
    if (op === "link") state.login = "reader";
    if (op === "wish") state.pending = [{ id: data.id, title: data.title, body: data.body, draft: 1, retryAt: 0 }];
    if (op === "retry") {
      if (fail) state.pending = [{ ...state.pending[0], draft: 0, retryAt: Math.floor(Date.now() / 1000) + 43200 }];
      else {
        state.pending = [];
        state.latest = 9;
      }
    }
    if (op === "star") {
      if (fail) return r.fulfill({ status: 403, json: { code: "REJECTED", message: "请检查 GitHub 权限" } });
      state.starred = true;
    }
    return r.fulfill({ json: state });
  });
  await page.goto("/settings");
  await button(page, "我要许愿").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("公开显示");
  await dialog.getByLabel("希望增加什么功能？").fill("收藏教学楼");
  await button(page, "保存待发").click();
  await button(page, "待发 1").click();
  await dialog.getByRole("button", { name: "连接 GitHub" }).click();
  await button(page, "使用本机 GitHub 连接").click();
  await button(page, "公开提交").click();
  await expect(dialog).toContainText("下次重试");
  await page.keyboard.press("Escape");
  await button(page, "为作者点赞").click();
  await expect(page.locator(".toast.error").filter({ hasText: "GitHub 权限" })).toBeVisible();
  await expect(button(page, "为作者点赞")).toBeEnabled();
  fail = false;
  await button(page, "待发 1").click();
  await button(page, "立即重试").click();
  await expect(button(page, "待发 1")).toHaveCount(0);
  await button(page, "为作者点赞").click();
  await expect(button(page, "为作者点赞")).toHaveCount(0);
  await page.reload();
  await expect(button(page, "@reader")).toBeVisible();
  await expect(button(page, "为作者点赞")).toHaveCount(0);
  expect(actions).toEqual(["wish", "link", "retry", "star", "retry", "star"]);
});

test("套餐与设备二次确认后重新核对，示例操作不接触真实设备", async ({ page }) => {
  // 北京已进入一月，UTC 仍在十二月。示例预约和下月套餐须指向同一个月。
  await page.clock.setFixedTime(new Date("2026-12-31T16:00:00Z"));
  await page.goto("/example/network");
  await button(page, "修改套餐").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("示例基础套餐").click();
  await button(page, "返回").click();
  await dialog.getByText("示例畅享套餐").click();
  await button(page, "确认预约").click();
  await expect(page.locator(".billing-plans")).toContainText("示例畅享套餐");
  await button(page, "修改套餐").click();
  await dialog.getByText("示例基础套餐").click();
  await expect(dialog).toContainText("原预约不会自动恢复");
  await button(page, "取消原预约并更换").click();
  await expect(page.locator(".billing-plans")).toContainText("示例基础套餐");
  await button(page, "已登录设备").click();
  await button(page, "下线").click();
  await expect(dialog).toContainText("当前连接也会中断");
  await button(page, "确认下线").click();
  await expect(dialog).toContainText("没有在线设备");
});

test("WebVPN 开关复用已登录会话，切换校内入口并保留原始地址", async ({ page }) => {
  const root = "https://webvpn.bjut.edu.cn/https/0123456789abc/";
  const my = "https://webvpn.bjut.edu.cn/https/abc123/";
  const links = { "https://jwglxt.bjut.edu.cn": root, "https://my.bjut.edu.cn": my };
  const switches: unknown[] = [];
  let state = "connected";
  let logins = 0;
  await page.route("**/api/webvpn/status", r => r.fulfill({ json: { state } }));
  await page.route("**/api/webvpn/links", r => r.fulfill({ json: state === "connected" ? links : {} }));
  await page.route("**/api/webvpn/connect", r => { ++logins; return r.abort(); });
  await page.route("**/api/webvpn/switch", r => {
    const body = r.request().postDataJSON();
    switches.push(body);
    state = body.enabled ? "connected" : "direct";
    return r.fulfill({ json: { state } });
  });
  await page.goto("/settings");
  const toggle = page.getByRole("checkbox", {name: "校外自动使用 WebVPN"});
  await expect(toggle).toBeChecked();
  await page.getByText("常用网站", { exact: true }).click();
  const classroom = page.getByRole("link", { name: "查询空闲教室" });
  const portal = page.getByRole("link", { name: "MY 门户" });
  const input = page.getByLabel("教务管理系统地址");
  const path = "cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155";
  await expect(classroom).toHaveAttribute("href",root + path);
  await expect(portal).toHaveAttribute("href", my);
  await expect(input).toHaveValue(root);
  await expect(input).not.toBeEditable();
  await expect(page.locator(".site-directory a").filter({ hasText:"GitHub" })).toHaveAttribute("href",/^https:\/\/github\.com\//);
  await toggle.uncheck();
  await expect(classroom).toHaveAttribute("href","https://jwglxt.bjut.edu.cn/" + path);
  await expect(portal).toHaveAttribute("href", "https://my.bjut.edu.cn/");
  await expect(input).toHaveValue(settings.baseUrl);
  await expect(input).toBeEditable();
  await toggle.check();
  await expect(classroom).toHaveAttribute("href", root + path);
  await expect(portal).toHaveAttribute("href", my);
  await page.goto("/network");
  await expect(toggle).toBeChecked();
  expect(switches).toEqual([{ enabled: false }, { enabled: true }]);
  expect(logins).toBe(0);
});

test("首次使用可以先登录 WebVPN，不提交教务密码", async ({ page }) => {
  const requests: unknown[] = [];
  await page.route("**/api/settings", (r) => r.fulfill({ json: { ...settings, username: "", hasPassword: false } }));
  await page.route("**/api/webvpn/connect", (r) => {
    requests.push(r.request().postDataJSON());
    return r.fulfill({ json: { state: "connected" } });
  });
  await page.setViewportSize({ width: 370, height: 380 });
  await page.goto("/");
  await expect(button(page, "校外登录")).toBeDisabled();
  await page.getByLabel("教务账号").fill(" student ");
  await page.getByLabel("教务密码").fill("fixture-password");
  await button(page, "校外登录").click();
  await expect(button(page, "WebVPN 已连接")).toBeDisabled();
  await expect(button(page, "连接并同步")).toBeEnabled();
  expect(requests).toEqual([{ username: "student" }]);
  await page.getByLabel("教务账号").fill("student2");
  await expect(button(page, "校外登录")).toBeEnabled();
});

test.describe("移动端", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 375, height: 690 },
    isMobile: async ({ browserName }, use) => use(browserName !== "firefox"),
  });
  test("外框固定，长列表内部滚动后仍可查询其他校区", async ({ page }) => {
    await page.goto("/example/classrooms");
    await expect(page.locator(".room-group li")).toHaveCount(30);
    const shell = page.locator(".sidebar");
    const original = await shell.boundingBox();
    const view = page.locator(".page>.view-stack>.view-layer").last();
    const pos = await view.evaluate((el) => {
      const viewport = globalThis as unknown as {
        scrollTo(x: number, y: number): void;
        scrollX: number;
        scrollY: number;
      };
      const list = el as { scrollTo(x: number, y: number): void; scrollTop: number; scrollLeft: number };
      viewport.scrollTo(80, 100);
      list.scrollTo(80, 300);
      return { y: viewport.scrollY, x: viewport.scrollX, inner: list.scrollTop, innerX: list.scrollLeft };
    });
    expect(pos).toMatchObject({ x: 0, y: 0, innerX: 0 });
    expect(pos.inner).toBeGreaterThan(0);
    await expect(view).toHaveCSS("overscroll-behavior-y", "auto");
    await expect(page.locator("html")).toHaveCSS("overscroll-behavior-x", "none");
    await expect(page.locator("html")).toHaveCSS("overscroll-behavior-y", "auto");
    expect(await shell.boundingBox()).toEqual(original);
    await page.getByRole("combobox", { name: "校区" }).click();
    await page.getByRole("option", { name: "通州校区" }).click();
    await page.getByRole("combobox", { name: "教学楼" }).click();
    await expect(page.getByRole("option", { name: "2教", exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "通2教", exact: true }).click();
    await button(page, "查询").click();
    await expect(page.locator(".room-group")).toHaveCount(1);
    await expect(page.locator(".room-group li")).toHaveCount(8);
    await expect(page.locator(".room-results h3")).toContainText("通州校区");
    await expect(page.locator(".room-group h4")).toHaveText("通2教");
    await page.getByRole("searchbox").fill("无此教室");
    await expect(page.getByText("没有匹配的教室")).toBeVisible();
  });
});

function delayClassroomRead() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const classroomOptions = {
  term: "2026-2027-1", start: "2026-09-07", end: "2026-09-16", campus: "1", type: "", types: [],
  campuses: [{ label: "本部", value: "1", buildings: [], periods: ["08:00-08:45", "08:50-09:35"] }],
};
const exampleRoom = { name: "1教203", id: "203", building: "1教", kind: "多媒体", seats: 80 };

test("选课读取缓慢时仍能进页，关闭时只用同学期缓存作参考，快速切换只留目标页", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.setFixedTime(new Date("2026-12-28T09:00:00+08:00"));
  const term = { code: "2026-2027-1", year: 2026, semester: 1, startDate: "2026-12-28", maxWeek: 16 };
  const revision = { id: 1, termCode: term.code, observedAt: stamp, lessonCount: 1, added: 1, removed: 0 };
  await page.route("**/api/timetable**", r => r.fulfill({ json: {
    currentTerm: term.code, terms: [{ ...term, checkedAt: stamp }], revisions: [revision],
    snapshot: { term, revision, periods: [], lessons: [{
      key: "only", name: "离散数学", teacher: "教师", campus: "本部", campusId: "1", courseCode: "A1",
      location: "教室1", day: 1, startPeriod: 1, endPeriod: 2, weeks: [1, 2], weekText: "1-2周", note: "",
    }] },
  } }));
  const gate = delayClassroomRead();
  let reads = 0;
  const writes: string[] = [];
  let enrollmentTerm = term.code;
  await page.route("**/api/enrollment**", async r => {
    if (r.request().method() !== "GET") {
      writes.push(r.request().url());
      return r.abort();
    }
    reads++;
    await gate.promise;
    return r.fulfill({ json: {
      term: enrollmentTerm, revision: "1", search: null, checkedAt: stamp,
      notice: "暂未开放", timetable: null,
    } });
  });
  await page.goto("/timetable");
  const current = page.locator('.view-layer[data-phase="current"]');
  await expect(current.locator(".tt-desktop .tt-lesson")).toContainText("离散数学");
  await button(page, "选课").click();
  try {
    await expect.poll(() => reads).toBe(1);
    await expect(current.locator(".enroll-loader")).toBeVisible({ timeout: 1700 });
    await expect(button(page, "周课表")).toBeEnabled();
    await expect(current.locator(".class-week, .tt-desktop")).toHaveCount(0);
  } finally { gate.resolve(); }
  await expect(current.locator(".enroll-calendar h3")).toHaveText("课表参考");
  await expect(current.locator(".class-week")).toContainText("离散数学");
  await button(page, "周课表").click();
  await expect(current.locator(".tt-desktop")).toBeVisible();
  enrollmentTerm = "2026-2027-2";
  await button(page, "选课").click();
  await expect(current.locator(".enroll-schedule-empty")).toBeVisible();
  await expect(current.locator(".class-week")).toHaveCount(0);
  await button(page, "周课表").click();
  await button(page, "选课").click();
  await button(page, "周课表").click();
  await expect(current.locator(".tt-desktop")).toBeVisible();
  await expect(page.locator(".view-layer")).toHaveCount(1);
  expect(writes).toEqual([]);
});

test("慢速切到空教室时不被请求卡住，切回后复用记录", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1190, height: 520 });
  const gate = delayClassroomRead();
  await page.route("**/api/enrollment", r => r.fulfill({ json: {
    term: classroomOptions.term, revision: "1", search: null, checkedAt: stamp,
    notice: "", timetable: { checkedAt: stamp, weeks: 16, periods: 12, courses: [] },
  } }));
  let options = 0, searches = 0;
  await page.route("**/api/classrooms/options", async r => {
    options++;
    await gate.promise;
    return r.fulfill({ json: classroomOptions });
  });
  await page.route("**/api/classrooms/search", r => {
    searches++;
    return r.fulfill({ json: { rooms: [exampleRoom] } });
  });
  const visit = (name: string) => page.getByRole("link", { name, exact: true }).click();
  await page.goto("/enrollment");
  const old = page.locator('.view-layer[data-view="/enrollment"]');
  await expect(old.locator(".enroll-calendar")).toBeVisible();
  const y = await old.evaluate(el => {
    const node = el as { scrollTop: number };
    node.scrollTop = 80;
    return node.scrollTop;
  });
  expect(y).toBeGreaterThan(0);
  await visit("空教室");
  try {
    await expect.poll(() => options).toBe(1);
    await expect(page.locator('.view-layer[data-phase="current"] .rooms-placeholder')).toBeVisible({ timeout: 1700 });
    await expect(old).toHaveCount(0);
    expect(searches).toBe(0);
  } finally { gate.resolve(); }
  await expect(page.locator(".room-group li")).toHaveCount(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/enrollment$/);
  await expect(old.locator(".enroll-calendar")).toBeVisible();
  await visit("空教室");
  await expect(page.locator('.view-layer[data-phase="current"] .room-group li')).toHaveCount(1);
  await expect(page.locator(".toast")).toHaveCount(0);
  expect([options, searches]).toEqual([1, 1]);
});

test("跨天结果与单间占用表，手动查询和失败保留凸起阴影及缓存", async ({ page }) => {
  await page.clock.setFixedTime(new Date(stamp));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const requests: unknown[] = [];
  const notices = ["（具体上课安排须登录日新学堂，查看老师发布的通知）", "(同步远程教学)", "（由任课教师安排）"]
    .map((name, i) => ({ ...exampleRoom, id: "note-" + i, name }));
  const gate = delayClassroomRead();
  await page.route("**/api/classrooms/options", r => r.fulfill({ json: classroomOptions }));
  await page.route("**/api/classrooms/search", async r => {
    requests.push(r.request().postDataJSON());
    if (requests.length === 2) await gate.promise;
    if (requests.length > 2) return r.fulfill({ status: 502, json: { code: "CAMPUS_UNAVAILABLE", message: "查询暂时失败" } });
    return r.fulfill({ json: { rooms: [...notices, exampleRoom] } });
  });
  let reads = 0;
  await page.route("**/api/classrooms/schedule", r => {
    const { room, date } = r.request().postDataJSON();
    // The daily directory does not necessarily include a room found by time.
    if (!room) return r.fulfill({ json: { rooms: [...notices, { ...exampleRoom, name: "2教102", id: "102", building: "2教" }] } });
    reads++;
    const days = date === classroomOptions.start ? [1, null, 2, 0, 0, 1, 0] : [0, 0, 2];
    const available = days.map((n,i) => n == null ? null : i === 3 ? 1 : 3 & ~n);
    return r.fulfill({ json: { date, id: room.id, days, available } });
  });
  const choose = async (field: string, value: string) => {
    await page.getByRole("combobox", { name: field, exact: true }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  await page.goto("/classrooms");
  await expect(page.locator(".room-group li")).toHaveCount(1);
  await choose("开始日期", "09/07 · 周一");
  await choose("结束日期", "09/08 · 周二");
  await choose("开始节次", "第 2 节");
  await choose("结束节次", "第 1 节");
  await button(page, "查询").click();
  const toast = page.locator(".toast:not([data-queued])").filter({hasText: "空教室"});
  let shadow: string;
  try {
    await expect(toast).toBeVisible();
    shadow = await toast.evaluate(el => (globalThis as unknown as {
      getComputedStyle(node: unknown): { boxShadow: string }
    }).getComputedStyle(el).boxShadow);
  } finally { gate.resolve(); }
  const checkRaised = async (kind: string) => {
    const item = page.locator(".toast." + kind + "[data-transition]");
    await expect(item).toBeVisible();
    await item.evaluate(el => {
      const a = (el as {getAnimations(): Array<{animationName:string;currentTime:number;pause():void}>})
        .getAnimations().find(v => v.animationName === "notice-settled")!;
      a.pause();
      a.currentTime = 2250;
    });
    await expect(item).toHaveCSS("box-shadow", shadow);
    const background = await page.locator(".room-query").evaluate(el =>
      (globalThis as unknown as {getComputedStyle(node: unknown): {backgroundColor: string}}).getComputedStyle(el).backgroundColor);
    await expect(item).toHaveCSS("background-color", background);
    await expect(item).toHaveCSS("color", kind === "success" ? "rgb(21, 119, 97)" : "rgb(174, 56, 77)");
  };
  await checkRaised("success");
  expect(requests[1]).toMatchObject({ date: "2026-09-07", endDate: "2026-09-08", first: 2, last: 1 });
  await button(page, "刷新空教室").click();
  await checkRaised("error");
  await expect(page.locator(".room-results")).toContainText("上次结果");
  await button(page, "查看1教203占用表").click();
  const board = page.getByRole("table", { name: "1教203 第 1 周占用表" });
  await expect(board.locator("td[data-state=used]")).toHaveCount(3);
  await expect(board.locator("td[data-state=unknown]")).toHaveCount(1);
  await expect(board.locator("td[data-state=free]")).toHaveCount(9);
  await expect(board.locator("td[data-state=unavailable]")).toHaveAccessibleName("2026-09-10 周四 第 2 节 不可用");
  await button(page, "下一周").click();
  await expect(page.locator(".room-board td[data-state=free]")).toHaveCount(5);
  await button(page, "上一周").click();
  await expect(board.locator("td[data-state=used]")).toHaveCount(3);
  expect(reads).toBe(2);
  const room = page.getByRole("combobox", { name: "教室名称" });
  await choose("教学楼", "2教");
  await expect(room).toHaveValue("2教102");
  await room.click();
  await expect(page.getByRole("option", { name: "1教203" })).toHaveCount(0);
  await room.press("Escape");
  await choose("教学楼", "全部教学楼");
  await room.fill("");
  await expect(page.getByRole("option", { name: /日新学堂|同步远程教学|任课教师安排/ })).toHaveCount(0);
  await room.fill("２教");
  await room.press("Enter");
  await expect(page.locator(".room-board h3")).toHaveText("2教102");
  await room.fill("203");
  await room.press("Enter");
  await expect(board.locator("td[data-state=used]")).toHaveCount(3);
  await choose("查看周次", "全学期");
  await expect(page.locator(".room-board")).toHaveCount(2);
  await page.locator(".room-board").last().scrollIntoViewIfNeeded();
  await expect(page.locator(".room-board").last().locator("td[data-state=free]")).toHaveCount(5);
});
