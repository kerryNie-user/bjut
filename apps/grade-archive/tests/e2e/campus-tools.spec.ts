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
  // This single session covers first use, six pages, two dialogs and signing out of demo mode.
  test.setTimeout(60_000);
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
  await expect(page.locator(".home-rail")).toHaveCount(1);
  await expect(page.getByText("最近课程", { exact: true })).toHaveCount(0);
  const left = (await page.locator(".dashboard").boundingBox())!;
  const right = (await page.locator(".home-rail").boundingBox())!;
  expect(right.x).toBeGreaterThan(left.x + left.width);
  expect(right.y).toBe(left.y);
  await nav(page, "成绩明细").click();
  await button(page, "培养方案").click();
  await page.getByText("专业选修", { exact: true }).click();
  await expect(page.locator(".study-course")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link")).toHaveText([
    "总览", "成绩明细", "课表", "空教室", "学习通资料", "邮箱", "网络", "设置",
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
  await page.getByRole("checkbox", { name: "成绩总览" }).uncheck();
  await nav(page, "总览").click();
  await expect(page.locator(".home-agenda h3")).toHaveText(["今日安排", "近期考试"]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
  expect(hits).toEqual([]);
  await page.getByRole("link", { name: "退出示例" }).click();
  await expect(button(page, "稍后设置")).toBeVisible();
});

test("首页三个开关独立保存，全部关闭后可以单独打开一项", async ({ page }) => {
  await page.goto("/settings");
  const section = page.locator("#home-layout");
  const toggle = (name: string) => section.getByRole("checkbox", { name });
  await expect(section.getByRole("checkbox")).toHaveCount(3);
  await expect(section.getByRole("button")).toHaveCount(0);
  await toggle("成绩总览").uncheck();
  await page.reload();
  await expect(toggle("成绩总览")).not.toBeChecked();
  await expect(toggle("今日安排")).toBeChecked();
  await toggle("今日安排").uncheck();
  await toggle("近期考试").uncheck();
  await nav(page, "总览").click();
  await page.getByRole("link", { name: "设置首页显示" }).click();
  await expect(section).toBeInViewport();
  await toggle("近期考试").check();
  await nav(page, "总览").click();
  await expect(page.locator(".home-agenda h3")).toHaveText(["考试安排"]);
  await expect(page.locator(".dashboard-summary")).toHaveCount(0);
});

test("窄屏按固定顺序展示，保留旧版每项的开关", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await page.goto("/settings");
  await page.evaluate(() => localStorage.setItem("bjut:home-layout", JSON.stringify([
    { id: "exams", visible: true }, { id: "grades", visible: false }, { id: "today", visible: true },
  ])));
  await page.reload();
  const section = page.locator("#home-layout");
  await expect(section.locator("label")).toHaveText(["成绩总览", "今日安排", "近期考试"]);
  await expect(section.getByRole("checkbox", {name: "成绩总览"})).not.toBeChecked();
  await expect(section.getByRole("checkbox", {checked: true})).toHaveCount(2);
  await expect(section.getByRole("button")).toHaveCount(0);
  expect(await section.evaluate(el => { const rect = el as { scrollWidth: number; clientWidth: number }; return rect.scrollWidth <= rect.clientWidth; })).toBe(true);
  await nav(page, "总览").click();
  await expect(page.locator(".home-agenda h3")).toHaveText(["考试安排"]);
  await expect(page.locator(".dashboard-summary")).toHaveCount(0);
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
  await expect(page.locator("button.tt-next")).toHaveCount(0);
  const exam = page.locator(".tt-day").filter({ hasText: "周四" }).locator(".tt-day-exam");
  await expect(exam).toContainText("14:00–16:00");
  await expect(exam).toContainText("教室1 · 座位号 1");
  await expect(page.locator(".tt-day").filter({ hasText: "周五" }).locator(".tt-day-exam")).toContainText("学习通");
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
  await nav(page, "课表").click();
  await button(page, "考试安排").click();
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
  // Resolve before React can paint an intermediate loading state, then retry normally.
  await page.evaluate(() => {
    const read = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (url, init) => {
      if (url !== "/api/network/devices") return read(url, init);
      globalThis.fetch = read;
      return Promise.resolve(Response.json({ code: "UNAVAILABLE", message: "服务暂不可用" }, { status: 502 }));
    };
  });
  await button(page, "刷新设备").click();
  await expect(page.locator(".toast.error").filter({ hasText: "显示上次查询结果" })).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("120.0 MB");
  await button(page, "刷新设备").click();
  await expect(page.locator(".toast.success").filter({ hasText: "已更新设备列表" })).toBeVisible();
  await expect(page.locator(".toast.error").filter({ hasText: "显示上次查询结果" })).toHaveCount(0);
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
  await page.route("**/api/exams**", r => r.fulfill({ json: {
    termCode: autumn.code, currentTerm: autumn.code, terms: [spring.code, autumn.code], checkedAt: "2026-12-27T00:00:00Z",
    exams: [
      { name: "同日考试", time: "2026-12-28 10:00-12:00" },
      { name: "期末考试", time: "2027-01-05 14:00-16:00" },
    ].map(e => ({ ...e, campus: "本部", courseCode: "", location: "1教301", seat: "08" })),
  } }));
  await page.goto("/timetable");
  await expect(page.getByRole("combobox", { name: "学期" })).toContainText("第 1 学期");
  await expect(page.locator(".tt-desktop .tt-lesson")).toContainText("课程1");
  await nav(page, "总览").click();
  const current = page.locator(".home-agenda .ongoing");
  await expect(current).toContainText("课程1");
  await expect(current).toContainText("上课中");
  expect(writes).toEqual([]);
  await expect(page.locator(".home-agenda .next-lesson")).toHaveCount(0);
  const rail = page.locator(".home-agenda");
  await expect(rail).not.toContainText("课程2");
  await expect(rail.locator(".home-appointments").first().locator("strong")).toHaveText(["课程1", "同日考试"]);
  await expect(rail.locator(".home-exam")).toHaveCount(2);
  await expect(rail.locator(".home-exam").first()).toContainText("座位号 08");
  await current.click();
  await expect(page).toHaveURL(/timetable\?term=2026-2027-1$/);
  await expect(page.locator(".tt-meta")).not.toContainText(/下一节|考试|条安排|暂无后续/);
  await expect(page.locator(".tt-desktop .tt-day-exam")).toContainText("同日考试");
  await button(page, "下一周").click();
  await expect(page.locator(".tt-desktop .tt-day-exam")).toContainText("期末考试");
  await expect(page.locator(".tt-week-empty")).toHaveCount(0);
  await expect(page.locator(".tt-lesson")).toHaveCount(0);
  await page.clock.setFixedTime(new Date("2026-12-28T00:45:00Z"));
  await nav(page, "总览").click();
  await expect(rail.locator("h3")).toHaveText(["考试安排"]);
  await expect(rail.locator("strong")).toHaveText(["同日考试", "期末考试"]);
  await expect(rail).not.toContainText(/下一节|课程1|课程2|没有课程/);
  await rail.locator(".home-exam").last().click();
  await expect(page.locator(".exam-focus")).toContainText("期末考试");
});

test("学习通账号导入失败可重试，旧手机号会从浏览器缓存中清除，断线仍能看上次作业", async ({ page }) => {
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
  const message = "学习通账号暂时无法导入，原文件已保留。";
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
  await page.getByText("账号与密码", { exact: true }).click();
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

test("作业范围按课程筛选并保留，目录和课程本地改名后仍能定位作业", async ({ page }) => {
  await page.goto("/example/learning");
  await button(page,"目录命名").click();
  const dialog=page.getByRole("dialog");
  await dialog.getByLabel("资料目录名").fill("讲义");
  await dialog.getByLabel("作业目录名").fill("讲义");
  await expect(dialog.getByRole("alert")).toContainText("不能重名");
  await expect(button(page,"保存")).toBeDisabled();
  await dialog.getByLabel("作业目录名").fill("练习");
  await button(page,"保存").click();
  await expect(dialog).toHaveCount(0);
  await button(page,"重命名课程1及目录").click();
  await expect(dialog.getByLabel("作业目录名")).toHaveValue("练习");
  await dialog.getByLabel("课程名称").fill("软件设计");
  await dialog.getByLabel("章节目录名").fill("单元");
  await button(page,"保存").click();
  await button(page,"打开软件设计文件夹").click();
  await expect(button(page, "打开文件夹 单元")).toBeVisible();
  await button(page,"作业清单").click();
  await expect(page.locator(".work-row")).toHaveCount(3);
  await button(page,"本学期").click();
  await expect(page.locator(".work-row")).toHaveCount(1);
  await expect(page.locator(".work-row")).toContainText("软件设计");
  const select=page.getByLabel("截止时间与提交状态");
  await select.click();
  await page.getByRole("option", {name:"全部 · 2",exact:true}).click();
  await expect(page.locator(".work-row")).toHaveCount(2);
  await page.getByLabel("搜索作业").fill("作业5");
  await button(page,"作业资料").click();
  await expect(page.getByText("作业5附件.pdf")).toBeVisible();
  await expect(button(page, "收起文件夹 练习")).toBeVisible();
  await button(page,"返回作业清单").click();
  await expect(button(page,"本学期")).toHaveAttribute("aria-pressed","true");
  await page.getByLabel("搜索作业").fill("");
  await button(page,"全部课程").click();
  await expect(page.locator(".work-row")).toHaveCount(5);
  await button(page,"资料目录").click();
  await button(page,"重命名软件设计及目录").click();
  await button(page,"恢复默认").click();
  await button(page,"保存").click();
  await expect(button(page,"重命名课程1及目录")).toBeVisible();
});

test("三组账号可单独设置、复制与清除，密码仅随对应请求发送", async ({ page }) => {
  const empty = { username: "", hasPassword: false };
  const accounts = { my: empty, network: empty };
  const changes: unknown[] = [];
  await page.route("**/api/settings", r => r.fulfill({ json: {
    username: "test-academic", hasPassword: true, syncTime: "08:30",
    baseUrl: "https://jwglxt.bjut.edu.cn/", localDomain: "bjut.com", weightedOnly: false, accounts,
  } }));
  await page.route("**/api/settings/credentials/*", r => {
    const request = r.request();
    const service = request.url().split("/").at(-1);
    if (service !== "my" && service !== "network") return r.abort();
    const body = request.postDataJSON();
    changes.push([service, request.method(), body]);
    accounts[service] = request.method() === "DELETE" ? empty :
      { username: body.copyAcademic ?? body.username, hasPassword: true };
    return r.fulfill({ status: 204 });
  });
  await page.goto("/settings#account-my");
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await expect(field("教务账号")).toHaveValue("test-academic");
  for (const label of ["MY 账号", "校园网账号", "MY 密码", "校园网密码"]) {
    await expect(field(label)).toHaveValue("");
  }
  await expect(page.locator(".settings-accounts")).toHaveJSProperty("open", true);
  await field("教务密码").fill("test-unsaved");
  await button(page, "显示密码").click();
  await expect(field("教务密码")).toHaveAttribute("type", "text");
  const toggle = page.locator(".settings-accounts summary");
  await toggle.click();
  await expect(field("教务密码")).toBeHidden();
  await expect(page.getByLabel("资料下载目录")).toBeVisible();
  await toggle.press("Enter");
  await expect(field("教务密码")).toHaveAttribute("type", "password");
  await expect(field("教务密码")).toHaveValue("test-unsaved");
  expect(changes).toEqual([]);
  await field("校园网账号").fill("test-network");
  await field("校园网密码").fill("test-net-secret");
  await page.locator("#account-my").getByRole("button", { name: "复制教务账号到 MY 门户" }).click();
  await button(page, "取消").click();
  expect(changes).toEqual([]);
  await page.locator("#account-my").getByRole("button", { name: "复制教务账号到 MY 门户" }).click();
  await button(page, "确认复制").click();
  await expect(field("MY 账号")).toHaveValue("test-academic");
  await expect(field("MY 密码")).toHaveValue("");
  await expect(field("校园网密码")).toHaveValue("test-net-secret");
  await page.setViewportSize({ width: 360, height: 740 });
  await button(page, "保存校园网账号").click();
  await expect(field("校园网密码")).toHaveValue("");
  await expect(field("教务密码")).toHaveValue("test-unsaved");
  await button(page, "移除 MY 账号").click();
  await button(page, "确认移除").click();
  await expect(field("MY 账号")).toHaveValue("");
  await expect(field("校园网账号")).toHaveValue("test-network");
  expect(changes).toEqual([
    ["my", "PUT", { copyAcademic: "test-academic" }],
    ["network", "PUT", { username: "test-network", password: "test-net-secret" }],
    ["my", "DELETE", { username: "test-academic" }],
  ]);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/test-net-secret|test-unsaved/);
  const box = await button(page, "保存校园网账号").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
});

test("手机课表能从日期直达考试，返回时保留周次和星期，减少动态效果时不叠页", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.setFixedTime(new Date("2026-12-23T10:19:00+08:00"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/example/timetable");
  const views = page.getByRole("group", { name: "课表视图" });
  await expect(views.getByRole("button")).toHaveText(["周课表", "选课", "考试安排"]);
  await button(page, "下一周").click();
  const sat = page.getByRole("tab", { name: /周六.*有考试/ });
  await sat.click();
  const entry = page.locator(".tt-mobile .tt-day-exam");
  await expect(entry).toContainText("课程3");
  await expect(entry).toContainText("14:00–16:00");
  await entry.click();
  await expect(page.locator(".exam-focus")).toContainText("课程3");
  await expect(nav(page, "课表")).toHaveAttribute("aria-current", "page");
  await expect(button(page, "考试安排")).toHaveAttribute("aria-pressed", "true");
  for (const name of ["周课表", "选课", "周课表"]) {
    await button(page, name).click();
    await expect(page.locator('.view-layer[data-phase="current"]')).toHaveAttribute("data-view",
      name === "选课" ? "/enrollment" : "/timetable");
    await expect(page.locator(".view-layer")).toHaveCount(1);
    await expect(page.locator(".view-stack[data-shared]")).toHaveCount(0);
  }
  await expect(page.getByRole("combobox", { name: "教学周" })).toHaveText("第 8 周");
  await expect(sat).toHaveAttribute("aria-selected", "true");
  await expect(entry).toContainText("课程3");
  await nav(page, "总览").click();
  await expect(page.locator(".home-agenda")).toBeVisible();
  const grades = (await page.locator(".dashboard").boundingBox())!;
  const day = (await page.locator(".home-rail").boundingBox())!;
  expect(day.y + day.height).toBeLessThan(grades.y);
});
