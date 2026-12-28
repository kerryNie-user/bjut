import { expect, test, type Page } from "@playwright/test";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const nav = (p: Page, name: string) => p.getByRole("navigation").getByRole("link", { name, exact: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("bjut:academic-auto-blocked", "1");
    Object.defineProperty(globalThis, "EventSource", { value: undefined });
  });
  // No test is allowed to submit credentials or contact any school service.
  await page.route("**/api/**", (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
});

test("示例入口、退出及页面切换均隔离真实缓存和请求", async ({ page }) => {
  await page.goto("/");
  await button(page, "体验示例").waitFor();
  await page.evaluate(() => localStorage.setItem("bjut:home-layout", "[]"));
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  const hits: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) hits.push(r.url());
  });
  await button(page, "体验示例").click();
  await expect(page.getByText("示例数据")).toBeVisible();
  await expect(page.locator(".score-face strong")).toHaveText("90.00");
  await nav(page, "成绩明细").click();
  await button(page, "培养方案").click();
  await page.getByText("专业选修", { exact: true }).click();
  await expect(page.locator(".study-course")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link")).toHaveText([
    "总览", "成绩明细", "课表", "考试安排", "学习通资料", "邮箱", "网络", "设置",
  ]);
  await nav(page, "邮箱").click();
  await expect(button(page, "进入邮箱")).toBeVisible();
  await expect(page.getByText("已绑定邮箱")).toHaveCount(0);
  await nav(page, "网络").click();
  await button(page, "已登录设备").click();
  await expect(page.getByRole("dialog")).toContainText("02:00:00:00:01:23");
  await expect(page.getByRole("dialog")).toContainText("192.0.2.17");
  await expect(page.getByRole("dialog")).toContainText("2001:db8:1234:5678:90ab:cdef:1234:5678");
  await button(page, "关闭").click();
  await nav(page, "设置").click();
  await button(page, "调整近期考试顺序").dragTo(button(page, "调整今日安排顺序"));
  await page.getByRole("checkbox", { name: "成绩总览" }).uncheck();
  await nav(page, "总览").click();
  await expect(page.locator(".home-agenda h3")).toHaveText(["近期考试", "今日安排"]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
  expect(hits).toEqual([]);
  await page.getByRole("link", { name: "退出示例" }).click();
  await expect(button(page, "稍后设置")).toBeVisible();
});

test("首页排序和隐藏跨刷新生效，隐藏全部后仍可恢复默认", async ({ page }) => {
  await page.goto("/settings");
  const today = button(page, "调整今日安排顺序");
  await today.press("ArrowUp");
  await expect(today).toBeFocused();
  await page.getByRole("checkbox", { name: "成绩总览" }).uncheck();
  await page.reload();
  await expect(page.locator("#home-layout li").first()).toContainText("今日安排");
  await page.getByRole("checkbox", { name: "今日安排" }).uncheck();
  await page.getByRole("checkbox", { name: "近期考试" }).uncheck();
  await nav(page, "总览").click();
  await page.getByText("调整首页布局").click();
  await expect(button(page, "恢复默认布局")).toBeInViewport();
  await button(page, "恢复默认布局").click();
  await nav(page, "总览").click();
  await expect(page.locator(".dashboard-summary")).toBeVisible();
  await expect(page.locator(".home-agenda h3")).toHaveText(["今日安排", "近期考试"]);
});

test("首页布局拖动支持跨行、取消和刷新，拖动名称不切换显隐", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 690 });
  await page.goto("/settings#home-layout");
  const section = page.locator("#home-layout");
  const labels = section.locator("li label");
  const top = button(page, "调整成绩总览顺序");
  const bottom = button(page, "调整近期考试顺序");
  const stored = () => page.evaluate(() => localStorage.getItem("bjut:home-layout"));
  await expect(section.getByRole("button", { name: /上移|下移/ })).toHaveCount(0);
  await expect(labels).toHaveText(["成绩总览", "今日安排", "近期考试"]);
  await section.scrollIntoViewIfNeeded();
  await top.hover();
  const last = (await bottom.boundingBox())!;
  const saved = await stored();
  await page.mouse.down();
  await page.mouse.move(last.x + 10, last.y + 20, { steps: 8 });
  await expect(section.locator("[data-moving]")).toContainText("成绩总览");
  expect(await stored()).toBe(saved);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(section.locator("[data-moving]")).toHaveCount(0);
  expect(await stored()).toBe(saved);
  await top.dragTo(bottom);
  await expect(labels).toHaveText(["今日安排", "近期考试", "成绩总览"]);
  await expect(page.getByRole("checkbox", { name: "成绩总览" })).toBeChecked();
  await page.reload();
  await expect(labels).toHaveText(["今日安排", "近期考试", "成绩总览"]);
  await section.scrollIntoViewIfNeeded();
  const name = labels.filter({ hasText: "成绩总览" });
  const box = (await name.boundingBox())!;
  await name.dragTo(labels.first(), { sourcePosition: { x: box.width - 9, y: 10 } });
  await expect(labels).toHaveText(["成绩总览", "今日安排", "近期考试"]);
  await expect(page.getByRole("checkbox", { name: "成绩总览" })).toBeChecked();
  await labels.filter({ hasText: "近期考试" }).click({ position: { x: box.width - 9, y: 10 } });
  await expect(page.getByRole("checkbox", { name: "近期考试" })).not.toBeChecked();
  await bottom.press("Home");
  await expect(labels).toHaveText(["近期考试", "成绩总览", "今日安排"]);
  await expect(bottom).toBeFocused();
  await bottom.press("End");
  await expect(labels).toHaveText(["成绩总览", "今日安排", "近期考试"]);
  await expect(page.getByRole("checkbox", { name: "近期考试" })).not.toBeChecked();
});

test("按周复制，按学期导出白底黑字课表，收起周末和切周不改变导出内容", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-23T10:19:00+08:00"));
  await page.addInitScript(`
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async v=>{window.copied=v}}});
    const write=CanvasRenderingContext2D.prototype.fillText;
    window.painted=[];
    window.textColors=new Set();
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y,maxWidth){
      if (!window.painted.length) window.background=[...this.getImageData(0,0,1,1).data];
      window.textColors.add(this.fillStyle);
      window.painted.push(text);
      return write.apply(this,arguments);
    };
  `);
  await page.goto("/example/timetable");
  await expect(page.locator(".tt-day")).toHaveCount(7);
  await expect(page.locator(".tt-meta")).not.toContainText("考试");
  await expect(page.locator("button.tt-next, .tt-day-exam, .tt-exam-mark")).toHaveCount(0);
  await button(page, "自动收起空周末").click();
  await expect(page.locator(".tt-day")).toHaveCount(6);
  await expect(page.locator(".tt-day").last()).toContainText("周日");
  await page.locator(".tt-lesson").first().click();
  const text = await page.evaluate<string>("window.copied");
  expect(text).toMatch(/课程1.*2026-12-21.*08:00.*教室1/);
  expect(text).not.toMatch(/教师|学号|备注/);
  const file = page.waitForEvent("download");
  const exportButton = button(page, "导出学期课表图片");
  await exportButton.click();
  expect((await file).suggestedFilename()).toBe("2026-2027学年-第1学期-课表.png");
  const picture = await page.evaluate<string>("window.painted.join(' ')");
  for (const text of ["学期课表", "2026–2027", "周一", "周六", "周日", "课程1", "第8周", "1–16周", "08:00–09:35"])
    expect(picture).toContain(text);
  expect(await page.evaluate("window.background")).toEqual([255, 255, 255, 255]);
  expect(await page.evaluate("[...window.textColors]")).toEqual(["#000000"]);
  expect(picture).not.toMatch(/教师|学号|备注|登录|总览/);
  await button(page, "下一周").click();
  await expect(page.locator(".tt-day").last()).toContainText("周六");
  await expect(button(page, "自动收起空周末")).toHaveAttribute("aria-pressed", "true");
  await page.evaluate("window.painted=[]");
  const second = page.waitForEvent("download");
  await exportButton.click();
  expect((await second).suggestedFilename()).toBe((await file).suggestedFilename());
  expect(await page.evaluate("window.painted.join(' ')")).toEqual(picture);
});

test("已交作业保留附件，未知时间保留原状态，考试标记可撤销", async ({ page }) => {
  await page.goto("/example/learning");
  await button(page, "作业清单").click();
  const select = page.getByLabel("截止时间与提交状态");
  await select.click();
  await page.getByRole("option", { name: /^时间未知/ }).click();
  await expect(page.locator(".work-state")).toHaveText("提交状态未知");
  await select.click();
  await page.getByRole("option", { name: /^已交/ }).click();
  await button(page, "作业资料").click();
  await expect(page.getByText("作业5附件.pdf")).toBeVisible();
  await nav(page, "考试安排").click();
  await expect(page.locator(".exam-table tbody tr")).toHaveCount(6);
  await expect(page.locator(".exams-page")).not.toContainText(/不限学期|[0-9] 场/);
  await expect(page.locator(".exam-meta")).toContainText("上次同步");
  const exam = page.locator(".exam-table tbody tr")
    .filter({ hasText: "教务" })
    .filter({ has: page.getByText("课程1", { exact: true }) });
  await expect(exam.locator(".exam-time")).toContainText("14:00–16:00");
  await expect(exam.locator(".exam-location")).toContainText("教室1");
  await expect(exam.getByText("本部")).toBeVisible();
  await expect(exam.locator(".exam-seat")).toHaveText("1", { useInnerText: true });
  await expect(exam.getByRole("button")).toHaveCount(0);
  await exam.locator(".exam-course").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "标记重复 测验1").click();
  await page.locator(".sheet-row").first().click();
  await expect(page.locator(".exam-table tbody tr")).toHaveCount(6);
  await button(page, "查看重复标记 测验1").click();
  await page.getByRole("button", { name: /^撤销与/ }).click();
  await expect(button(page, "标记重复 测验1")).toBeVisible();
  await page.setViewportSize({ width: 360, height: 690 });
  await expect(exam.locator(".exam-seat")).toHaveText("座位号 1", { useInnerText: true });
  await expect(exam.getByText("本部")).toBeVisible();
});

test("暂缓提醒到同步结束，CSRF 刷新后合并通知并定位课程", async ({ page }) => {
  let token = 0;
  let takes = 0;
  const term = "2026-2027-1";
  await page.route("**/api/session", (r) => r.fulfill({ json: { csrfToken: String(++token).repeat(40) } }));
  await page.route("**/api/changes/take", (r) => {
    const attempt = ++takes;
    if (attempt === 1) return r.fulfill({ status: 403, json: { code: "INVALID_CSRF", message: "令牌已更新" } });
    expect(r.request().headers()["x-csrf-token"]).toBe("2".repeat(40));
    return r.fulfill({
      json: {
        busy: attempt === 2,
        items:
          attempt === 3
            ? [
                { kind: "grade", name: "课程 A", term, score: 98.2 },
                { kind: "correction", name: "课程 B", term },
                { kind: "exam", name: "期末考试", term },
                { kind: "material", name: "课程 C", scope: "chapters", courseId: "my-course" },
              ]
            : [],
      },
    });
  });
  await page.route("**/api/courses", (r) =>
    r.fulfill({
      json: [
        {
          id: "1",
          externalId: null,
          courseCode: "test",
          name: "课程 A",
          termCode: term,
          termName: term,
          credits: 2,
          scoreNumeric: 98.2,
          scoreText: "98.2",
          category: "必修",
          inclusionStatus: "included",
          inclusionSource: "rule",
          source: "jwgl",
        },
      ],
    }),
  );
  await page.goto("/courses");
  await expect(page.locator(".toast-region")).toHaveCount(0);
  const toast = page.locator(".toast-region");
  await expect(toast).toContainText("1 门出分", { timeout: 10000 });
  await expect(toast).toContainText("1 门成绩更正");
  await expect(toast).not.toContainText("98.2");
  await toast.getByText(/门出分/).click();
  await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(4);
  await expect(page.getByRole("link", { name: /课程 C/ })).toHaveAttribute(
    "href",
    "/learning?courseId=my-course&scope=chapters",
  );
  await page.getByRole("link", { name: /课程 A/ }).click();
  await expect(page).toHaveURL(/courses\?term=2026-2027-1&course=/);
  await expect(page.locator(".course-table tbody")).toContainText("98.2");
  await expect(page.locator(".toast-region")).toHaveCount(0);
  expect(token).toBe(2);
});

test("暂停和提醒独立保存，诊断复制不带网络标识，失败时设备清单可重看", async ({ page }) => {
  await page.addInitScript(`
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async v=>{window.copied=v}}});
  `);
  const network = {
    configured: true,
    environment: "campus",
    ssid: "private-wifi",
    state: "online",
    verification: "portal",
    wifiConnected: true,
    pause: null as { scope: string; until: number | null } | null,
    trafficMonitor: { threshold: 0, unavailable: false },
  };
  let issue: string | null = null;
  let devices = 0;
  const requests: string[] = [];
  await page.route("**/api/network**", (r) => {
    const path = new URL(r.request().url()).pathname;
    requests.push(path);
    if (path === "/api/network/billing")
      return r.fulfill({
        json: {
          checkedAt: new Date().toISOString(),
          balance: 2,
          source: "my",
          subscriptions: null,
        },
      });
    if (path === "/api/network/devices") {
      if (++devices > 1) return r.fulfill({ status: 502, json: { code: "UNAVAILABLE", message: "服务暂不可用" } });
      return r.fulfill({
        json: {
          checkedAt: new Date().toISOString(),
          devices: [
            {
              since: "2026-12-01 08:00",
              address: "•••.•••.•••.16",
              mac: "••:••:••:••:01:23",
              usageMb: 120,
            },
          ],
        },
      });
    }
    if (path === "/api/network/pause") {
      const req = r.request().postDataJSON();
      expect(req).toEqual({ scope: "all", minutes: network.pause ? 0 : null });
      network.pause = req.minutes === 0 ? null : { scope: req.scope, until: null };
    }
    if (path === "/api/network/traffic") network.trafficMonitor.threshold = r.request().postDataJSON().threshold;
    const fault = issue
      ? { state: "unknown", errorCode: issue, error: "不公开的服务信息 10.2.3.4", verification: "unknown" }
      : {};
    return r.fulfill({ json: { ...network, ...fault } });
  });
  await page.goto("/network");
  await expect(page.getByRole("combobox", { name: /暂停范围|暂停时长/ })).toHaveCount(0);
  await button(page, "暂停自动联网").click();
  await expect(button(page, "恢复自动联网")).toBeVisible();
  expect(network.pause).toEqual({ scope: "all", until: null });
  await button(page, "流量提醒").click();
  await page.getByLabel("流量提醒阈值").fill("160");
  await button(page, "开启提醒").click();
  await expect(button(page, "流量提醒")).toContainText("160 MiB");
  await page.reload();
  await expect(button(page, "恢复自动联网")).toBeVisible();
  await expect(page.locator(".network-actions")).not.toContainText(/全部网络|30 分钟/);
  await expect(button(page, "立即联网")).toBeEnabled();
  await button(page, "恢复自动联网").click();
  await expect(button(page, "暂停自动联网")).toBeVisible();
  expect(network.pause).toBeNull();
  await expect(button(page, "流量提醒")).toContainText("160 MiB");
  expect(requests).not.toContain("/api/network/devices");
  await button(page, "已登录设备").click();
  await expect(page.getByRole("dialog")).toContainText("••:••:••:••:01:23");
  await button(page, "刷新设备").click();
  await expect(page.getByRole("dialog")).toContainText("显示上次查询结果");
  await expect(page.getByRole("dialog")).toContainText("120.0 MB");
  await button(page, "关闭").click();
  for (const [code, title] of [
    ["dns_failed", "校园域名解析失败"],
    ["portal_timeout", "认证服务超时"],
    ["credential_rejected", "账号或密码被拒绝"],
    ["unknown", "不公开的服务信息"],
  ] as const) {
    issue = code;
    await button(page, "刷新网络状态").click();
    await expect(page.locator(".network-diagnostic strong")).toContainText(title);
  }
  await page.getByText("诊断详情").click();
  await button(page, "复制诊断").click();
  const text = await page.evaluate<string>("window.copied");
  expect(text).toContain("未分类");
  expect(text).not.toMatch(/10\.2|private-wifi|不公开|DNS/);
  expect(requests).not.toContain("/api/network/login");
});

test("教务提前发布新课表时，今日安排仍指向正在授课的学期", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-28T00:30:00Z"));
  await page.route("**/api/settings", (r) =>
    r.fulfill({
      json: {
        username: "student",
        hasPassword: true,
        syncTime: "08:30",
        baseUrl: "https://jwglxt.bjut.edu.cn/",
        localDomain: "bjut.com",
        weightedOnly: false,
      },
    }),
  );
  const autumn = { code: "2026-2027-1", year: 2026, semester: 1, startDate: "2026-12-28", maxWeek: 1 };
  const spring = { code: "2026-2027-2", year: 2026, semester: 2, startDate: "2027-02-22", maxWeek: 1 };
  const writes: string[] = [];
  await page.route("**/api/timetable**", (r) => {
    if (r.request().method() !== "GET") {
      writes.push(r.request().url());
      return r.abort();
    }
    const term = new URL(r.request().url()).searchParams.get("term") === autumn.code ? autumn : spring;
    const revision = {
      id: 1,
      termCode: term.code,
      observedAt: "2026-12-27T00:00:00Z",
      lessonCount: 1,
      added: 1,
      removed: 0,
    };
    return r.fulfill({
      json: {
        currentTerm: spring.code,
        terms: [spring, autumn].map((t) => ({ ...t, checkedAt: revision.observedAt })),
        snapshot: {
          term,
          revision,
          periods: [{ campusId: "1", period: 1, startTime: "08:00", endTime: "08:45" }],
          lessons: [
            {
              name: "课程" + term.semester,
              key: "a",
              day: 1,
              teacher: "教师",
              campus: "本部",
              location: "教室" + term.semester,
              courseCode: "",
              campusId: "1",
              startPeriod: 1,
              endPeriod: 1,
              weeks: [1],
              note: "",
              weekText: "1周",
            },
          ],
        },
        revisions: [revision],
      },
    });
  });
  await page.goto("/");
  const current = page.locator(".home-agenda .ongoing");
  await expect(current).toContainText("课程1");
  await expect(current).toContainText("上课中");
  expect(writes).toEqual([]);
  await expect(page.locator(".home-agenda .next-lesson")).toContainText("下一节 · 课程2");
  await current.click();
  await expect(page).toHaveURL(/timetable\?term=2026-2027-1$/);
  await expect(page.locator(".tt-meta")).not.toContainText(/下一节|考试|条安排|暂无后续/);
});

test("学习通凭据迁移失败可重试，旧手机号会从浏览器缓存中清除，断线仍能看上次作业", async ({ page }) => {
  const key = "bjut:page:v1:learning:settings:";
  const phone = "13800000000";
  await page.addInitScript(
    ({ key, phone }) => {
      if (!localStorage.getItem(key))
        localStorage.setItem(
          key,
          JSON.stringify({ generation: "", data: { saved: true, phone, root: "示例目录" } }),
        );
    },
    { key, phone },
  );
  let restored = false;
  let offline = false;
  const message = "学习通凭据未迁移，原文件已保留。";
  await page.route("**/api/learning", (r) =>
    r.fulfill({
      json: {
        phone,
        saved: true,
        root: "示例目录",
        loggedIn: true,
        busy: false,
        ...(!restored ? { vaultWarning: message } : {}),
        courses: [],
        libraryId: "demo",
        selectedCourseIds: [],
        job: { state: "idle" },
      },
    }),
  );
  await page.route("**/api/learning/restore", (r) => {
    restored = true;
    return r.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/learning/tasks", (r) => {
    if (offline) return r.fulfill({ status: 503, json: { code: "TEMPORARY", message: "暂时不可用" } });
    return r.fulfill({
      json: {
        checkedAt: "2026-12-27T07:00:00Z",
        items: [
          {
            id: "a".repeat(64),
            title: "作业 A",
            course: "课程 A",
            courseId: null,
            state: "unknown",
            status: "",
            at: null,
            estimated: false,
            direct: false,
          },
        ],
      },
    });
  });
  await page.goto("/settings");
  const warning = page.locator(".settings-vault-warning");
  await expect(warning).toContainText(message);
  await expect(page.getByLabel("学习通手机号")).toHaveValue(phone);
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).not.toContain(phone);
  await warning.getByRole("button", { name: "重试" }).click();
  await expect(warning).toHaveCount(0);
  expect(restored).toBe(true);
  await nav(page, "学习通资料").click();
  await button(page, "作业清单").click();
  await expect(page.locator(".work-row")).toContainText("作业 A");
  offline = true;
  await page.reload();
  await expect(page.locator(".work-stamp")).toContainText("已保留上次清单");
  await expect(page.locator(".work-row")).toContainText("提交状态未知");
  await expect(page.locator(".work-row")).toContainText("作业 A");
});
