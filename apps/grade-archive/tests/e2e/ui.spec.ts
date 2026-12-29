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
  await expect(links).toHaveCount(9);
  for (const [width, height] of [[1470, 900], [1470, 792], [1728, 781], [1440, 720],
    [1024, 700], [825, 650], [1440, 604]] as const) {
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
  for (let i = 1; i < 9; i++) {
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
});

test("通知逐个从右向左分配，原有位置保持不变，右边可重用，窄屏留出更多入口", async ({ page }) => {
  await page.goto("/example/timetable");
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
  expect(right.x - left.x - left.width).toBe(12);
  finished = true;
  await expect(progress).toHaveCount(0);
  expect(await toast.boundingBox()).toEqual(left);
  await page.reload();
  await expect(button(page, "自动收起空周末")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".tt-day")).toHaveCount(5);
});

test("标题变长时折叠气泡，缩短后恢复，更多列表支持键盘和外部点击", async ({ page }) => {
  await page.setViewportSize({ width: 1110, height: 750 });
  await page.goto("/example/timetable");
  const nav = (name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });
  const more = page.getByRole("button", { name: /更多通知/ });
  const visible = page.locator(".toast:not([data-queued])");
  const list = page.getByRole("region", { name: "更多通知" });
  await page
    .locator(".tt-desktop .tt-lesson")
    .first()
    .evaluate((el) => {
      for (let i = 0; i < 14; i++) (el as { click: () => void }).click();
    });
  await expect(visible).toHaveCount(3);
  const fixed = await visible.first().boundingBox();
  await nav("学习通资料").click();
  await expect(page.locator(".topbar h2")).toHaveText("学习通资料");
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
  await nav("课表").click();
  await expect(list).toHaveCount(0);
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
