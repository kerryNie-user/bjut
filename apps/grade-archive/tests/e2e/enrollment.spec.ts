import { expect, test, type Page } from "@playwright/test";
import type { Enrollment, Section } from "../../src/domain/enrollment.js";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const combo = (p: Page, name: string) => p.getByRole("combobox", { name });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("bjut:academic-auto-blocked", "1");
    Object.defineProperty(globalThis, "EventSource", { value: undefined, configurable: true });
  });
  // Only the isolated local site's ordinary reads are allowed through.
  await page.route("**/api/**", r => r.request().method() === "GET" ? r.continue() : r.abort());
});

test("示例按星期和类别查询，过滤冲突，所有数据留在示例中", async ({ page }) => {
  const api: string[] = [];
  page.on("request", req => { if (new URL(req.url()).pathname.startsWith("/api/")) api.push(req.url()); });
  await page.goto("/example/enrollment");
  await combo(page, "上课星期").click();
  await page.getByRole("option", { name: "周五" }).click();
  await button(page, "查询").click();
  const rows = page.locator(".enroll-table tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText("时间冲突");
  await page.getByRole("checkbox", { name: /仅看未选/ }).check();
  await expect(rows).toHaveCount(1);
  await button(page, "校选专业课").click();
  await button(page, "查询").click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole("cell")).toHaveCount(4);
  await expect(rows.getByRole("button")).toHaveCount(0);
  expect(api).toEqual([]);
});

const section: Section = {
  id: "major-1", category: "major", code: "A100", name: "示例选修课", className: "(2026-2027-2)-A100-01",
  credits: "2.0", teacher: "教师甲", schedule: "星期五第1-2节{1-16周}", room: "一教201", campus: "本部",
  count: 20, capacity: 40, capped: false, chosen: false, note: "", conflict: null, restriction: null,
};
const stamp = "2026-12-29T02:00:00Z";

async function mockEnrollment(page: Page) {
  const state: Enrollment = { term: "2026-2027-2", notice: "", timetable: null,
    checkedAt: null, search: null, revision: "initial" };
  const calls: string[] = [];
  await page.route("**/api/enrollment**", route => {
    if (route.request().method() !== "GET") calls.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: state });
  });
  return {state, calls};
}

test("已选课表支持按周筛选、连堂、键盘定位与手动刷新", async ({ page }) => {
  const { state, calls } = await mockEnrollment(page);
  state.timetable = {
    checkedAt:stamp, weeks:16, periods:12,
    courses: [
      { name: "已选甲", meetings: [{ day: 5, first: 1, last: 2, weeks: Array.from({length:16},(_,i)=>i+1) }] },
      { name: "已选乙", meetings: [{ day: 2, first: 5, last: 6, weeks: [1,3,5,7,9,11,13,15] }] },
      { name: "待排课", meetings: [] },
    ],
  };
  await page.goto("/enrollment");
  await expect(page.locator(".enroll-calendar .panel-heading h3")).toHaveText("已选课表");
  await expect(page.locator(".class-period button")).toHaveCount(42);
  await expect(page.locator(".class-period [data-filled]")).toHaveCount(2);
  const busy = page.getByRole("button",{ name: /周五 第 1–2 节/ });
  await expect(busy).toContainText("已选甲");
  await expect(page.locator(".class-period [data-regular]")).toHaveText(/已选甲/);
  await expect(page.locator(".class-period [data-partial]")).toHaveText(/已选乙/);
  await busy.click();
  await expect(page.locator(".class-detail")).toContainText("1–16周");
  await busy.press("ArrowDown");
  await expect(page.getByRole("button",{ name: /周五 第 3–4 节/ })).toBeFocused();
  await expect(page.locator(".class-detail")).toContainText("全学期空闲");
  await page.locator(".class-pending summary").click();
  await expect(page.locator(".class-pending")).toContainText("待排课");
  await expect(button(page, "培养方案")).toBeVisible();
  await combo(page,"已选周次").click();
  await page.getByRole("option", { name:"第 2 周", exact:true }).click();
  await expect(page.locator(".class-period [data-filled]")).toHaveCount(1);
  await expect(page.locator(".class-week")).not.toContainText("已选乙");
  expect(calls).toEqual([]);
  await button(page, "刷新已选课表").click();
  await expect(button(page, "刷新已选课表")).toBeEnabled();
  expect(calls).toEqual(["/api/enrollment/timetable"]);
});

for (const width of [390, 1280]) {
  test("滚动追加教学班，首批结果保留且不溢出 " + width, async ({page}) => {
    await page.setViewportSize({width, height:720});
    await page.goto("/example/enrollment");
    await button(page, "通识选修课").click();
    await button(page, "查询").click();
    const rows = page.locator(".enroll-table tbody tr");
    await expect(rows).toHaveCount(16);
    await expect(button(page, "下一页")).toHaveCount(0);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(20);
    await expect(rows.first()).toContainText("科技与社会");
    await expect(rows.last()).toContainText("写作基础");
    await expect(rows.getByRole("button")).toHaveCount(0);
    const bounds = await page.locator(".enrollment-page").boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  });
}

test("滚动遇到断线保留首批，重试沿用游标，空筛选不连续请求", async ({ page }) => {
  const { state, calls } = await mockEnrollment(page);
  const first = Array.from({ length: 16 }, (_, i) => ({
    ...section, id: "row-" + i, code: "A" + i, name: "课程" + i, chosen: true,
  }));
  state.search = { filter: { category: "major", day: 0, keyword: "" },
    rows: first, checkedAt: stamp, unscheduled: 0, more: true };
  const requests: unknown[] = [];
  await page.route("**/api/enrollment/more", route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort();
    state.revision = "next";
    state.search!.rows = [...first, { ...section, name: "新课程", chosen: true }];
    return route.fulfill({ json: state });
  });
  await page.goto("/enrollment");
  const rows = page.locator(".enroll-table tbody tr");
  await expect(rows).toHaveCount(16);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(button(page,"重新加载")).toBeEnabled();
  await expect(rows).toHaveCount(16);
  await button(page,"重新加载").click();
  await expect(rows).toHaveCount(17);
  await expect(rows.last()).toContainText("新课程");
  await page.getByRole("checkbox", { name: /仅看未选/ }).check();
  await expect(rows).toHaveCount(0);
  await expect(button(page, "加载更多")).toBeInViewport();
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
  expect(requests).toEqual([{ revision:"initial" },{ revision:"initial" }]);
  expect(calls).toEqual([]);
});

test("刷新页面后接收本机尚在处理的查课结果，不重复查询", async ({ page }) => {
  const { state, calls } = await mockEnrollment(page);
  state.reading = true;
  await page.goto("/enrollment");
  await expect(button(page,"查询")).toBeDisabled();
  state.reading = false;
  state.search = { filter: { category: "campus", day: 0, keyword: "示例" },
    rows: [{ ...section, category: "campus" }], checkedAt: stamp, unscheduled: 0, more: false };
  await expect(page.locator(".enroll-table tbody tr")).toHaveCount(1, {timeout: 8500});
  await expect(page.getByRole("searchbox")).toHaveValue("示例");
  await expect(button(page,"校选专业课")).toHaveAttribute("aria-pressed","true");
  expect(calls).toEqual([]);
});

test("周课表与选课双向连续缩放，返回时保留周次", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-12-23T09:10:00+08:00"));
  await page.goto("/example/timetable");
  await page.locator('.view-layer[data-phase="current"] .tt-board').waitFor();
  await button(page, "下一周").click();
  await expect(combo(page, "教学周")).toHaveText("第 8 周");
  await page.locator(".tt-desktop .tt-day-exam").first().waitFor();
  const weekly = (await page.locator(".tt-desktop").boundingBox())!;
  await page.evaluate(() => {
    type Rect = { x: number; y: number; width: number; height: number };
    type Motion = {
      startTime: number | null; currentTime: number | null; playState: string; playbackRate: number;
      effect: { getTiming(): {duration: number}; getKeyframes(): {transform?: string}[] };
    };
    type Node = {
      dataset: {phase: string}; querySelector(s: string): Node | null; getBoundingClientRect(): Rect;
      getAnimations(): Motion[];
    };
    const w = globalThis as unknown as {
      MutationObserver: new (cb: () => void) => {
        observe(node: Node, options: {attributes: true; attributeFilter: string[]}): void;
      };
      document: { querySelector(s: string): Node | null };
      requestAnimationFrame(cb:()=>void):void;
      layers: string[];
      travel: { phase: string; width: number; error: number }[];
    };
    w.layers = [];
    w.travel = [];
    function sample() {
      const layer = w.document.querySelector('.view-layer[data-view="/enrollment"]');
      if (layer) {
        w.layers.push(layer.dataset.phase);
        const moving = w.document.querySelector(".view-stack[data-shared]");
        const a = moving?.querySelector(".tt-desktop")?.getBoundingClientRect();
        const b = moving?.querySelector(".class-week")?.getBoundingClientRect();
        if (a && b) w.travel.push({
          phase: layer.dataset.phase, width: a.width,
          error: Math.max(Math.abs(a.x-b.x), Math.abs(a.y-b.y), Math.abs(a.width-b.width), Math.abs(a.height-b.height)),
        });
      }
    }
    function frame() { sample(); w.requestAnimationFrame(frame); }
    frame();

    // A busy runner can miss a whole paint. Also seek both real transforms on the same
    // timeline, keeping any start-time difference, then restore live playback before paint.
    new w.MutationObserver(() => {
      const stack = w.document.querySelector("main > .view-stack[data-shared]");
      if (!stack) return;
      const grids = [".tt-desktop", ".class-week"].map(selector =>
        stack.querySelector(selector)?.getAnimations().find(a => a.effect.getKeyframes().some(k => k.transform)));
      const [a, b] = grids;
      if (!a || !b || a.startTime === null || b.startTime === null ||
          a.playState !== "running" || b.playState !== "running") return;
      const times = [a.currentTime, b.currentTime] as const;
      const starts = [a.startTime, b.startTime] as const;
      try {
        for (const fraction of [.1, .25, .5, .75, .9]) {
          const instant = starts[0] + a.effect.getTiming().duration * fraction;
          a.currentTime = (instant - starts[0]) * a.playbackRate;
          b.currentTime = (instant - starts[1]) * b.playbackRate;
          sample();
        }
      } finally {
        [a.currentTime, b.currentTime] = times;
      }
    }).observe(w.document.querySelector("main > .view-stack")!, { attributes: true, attributeFilter: ["data-shared"] });
  });
  await button(page, "选课").click();
  const compact = (await page.locator('.view-layer[data-phase="current"] .class-week').boundingBox())!;
  expect(compact.width).toBeLessThan(weekly.width * .9);
  expect(Math.hypot(compact.x - weekly.x, compact.y - weekly.y)).toBeGreaterThan(15);
  await button(page, "周课表").click();
  await page.locator('.view-layer[data-phase="current"] .tt-board').waitFor();
  await expect(combo(page, "教学周")).toHaveText("第 8 周");
  await expect(page.locator(".view-layer")).toHaveCount(1);
  const report = await page.evaluate(() => {
    const w = globalThis as unknown as {layers: string[];
      travel: { phase: string; width: number; error: number }[]};
    return { phases: [...new Set(w.layers)], travel: w.travel };
  });
  expect(report.phases).toEqual(expect.arrayContaining(["entering", "leaving"]));
  for (const phase of ["entering", "leaving"]) {
    const frames = report.travel.filter(frame => frame.phase === phase);
    expect(frames.some(f => f.width > compact.width + 1 && f.width < weekly.width - 1)).toBe(true);
    expect(Math.max(...frames.map(f => f.error))).toBeLessThan(3);
  }
});
