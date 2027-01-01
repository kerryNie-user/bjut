import { expect, test, type Page } from "@playwright/test";

const dialog = (page: Page) => page.getByRole("dialog", { name: "使用引导" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const targets = [
  ["账号与密码", /账号与密码/],
  ["MY 门户", /用户名.*密码.*保存/],
  ["WebVPN", /校外自动使用 WebVPN/],
  ["切换视图", /邮件.*会话/],
  ["选择课程", /选择在学课程/],
  ["内容范围", /章节|资料|作业/],
  ["查询与下载", /查询在学课程.*下载在学课程/],
  ["单门课", /.+/],
  ["意见反馈", /我要许愿/],
] as const;

const scene = (page: Page) => dialog(page).frameLocator(".tour-preview");

async function checkSpotlight(page: Page, index: number) {
  const tour = dialog(page);
  const [title, text] = targets[index]!;
  const target = scene(page).locator("[data-guide-current]");
  await expect(tour.locator("strong")).toContainText(title);
  await expect(tour.locator("iframe")).toHaveAttribute("inert", "");
  await expect(tour.locator("iframe")).toHaveAttribute("src", /^\/example\/\w+\?preview=guide$/);
  await expect(target).toHaveText(text);
  await expect(target).toBeVisible();
  await expect(scene(page).locator("nav [data-guide-current]")).toHaveCount(0);
  await expect(tour.locator(".tour-arrow path").first()).toHaveAttribute("stroke-dasharray", "5 6");
  await expect(scene(page).locator(".topbar")).toHaveCSS("filter", /blur/);
  await expect(target).toHaveCSS("filter", "none");
  if (index === 1) {
    await expect(target.locator('input[type=password]')).toHaveValue("");
    await expect(target.locator('input[type=password]')).toHaveAttribute("readonly", "");
  }
  if (index === 2) await expect(target.locator("input")).toBeDisabled();
  if (index === 7) await expect(target).toHaveAttribute("aria-label", /打开.+文件夹/);
  await expect.poll(async () => {
    const item = await target.boundingBox();
    const ring = await tour.locator(".tour-ring").boundingBox();
    const card = await tour.locator(".tour-card").boundingBox();
    const { width, height } = page.viewportSize()!;
    if (!item || !ring || !card) return false;
    const layer = await scene(page).locator(".view-layer").boundingBox();
    if (!layer || item.y < layer.y - 1 || item.y + item.height > layer.y + layer.height + 1) return false;
    return Math.abs(ring.x - item.x + 4) < 2 && Math.abs(ring.y - item.y + 4) < 2 &&
      Math.abs(ring.width - item.width - 8) <= 1 && Math.abs(ring.height - item.height - 8) <= 1 &&
      ring.y >= 0 && ring.x >= 0 && ring.x + ring.width <= width && card.y >= ring.y + ring.height + 23 &&
      card.x >= 0 && card.x + card.width <= width + 1 && card.y + card.height <= height + 1;
  }).toBe(true);
}

test("首次稍后设置可跳过使用引导，重开不重复引导", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", r => r.request().method() === "GET" ? r.continue() : r.abort());
  await page.goto("/");
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "稍后设置").click();
  await checkSpotlight(page, 0);
  await button(page, "下一步").click();
  await checkSpotlight(page, 1);
  await button(page, "上一步").click();
  await checkSpotlight(page, 0);
  await button(page, "跳过").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("bjut:guide-seen"))).toBe("1");
  await page.reload();
  await button(page, "稍后设置").click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("设置可重看全部引导，保持页面、焦点和示例存储隔离", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/**", r => { requests.push(r.request().method()); return r.abort(); });
  await page.goto("/example/settings");
  const replay = button(page, "重看使用引导");
  await expect(replay).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  const before = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  await replay.press("Enter");
  await checkSpotlight(page, 0);
  await page.keyboard.press("ArrowRight");
  await checkSpotlight(page, 1);
  await page.keyboard.press("ArrowLeft");
  await checkSpotlight(page, 0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(replay).toBeFocused();
  await replay.click();
  for (const index of targets.keys()) {
    await checkSpotlight(page, index);
    await expect(page).toHaveURL(/\/example\/settings$/);
    await button(page, index === targets.length - 1 ? "完成" : "下一步").click();
  }
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator(".tour-preview")).toHaveCount(0);
  await expect(page.locator(".workspace")).toHaveCSS("filter", "none");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).toEqual(before);
  expect(requests).toEqual([]);
});

test("切换横竖屏和窗口大小后，箭头仍对准当前操作", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/example/?guide=1");
  for (const [index, [width, height]] of ([
    [1280, 750], [320, 620], [390, 844], [820, 360],
    [568, 320], [320, 246], [1024, 390], [920, 244], [360, 734],
  ] as const).entries()) {
    await page.setViewportSize({ width, height });
    await checkSpotlight(page, index);
    await button(page, index === targets.length - 1 ? "完成" : "下一步").click();
  }
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/example\/?$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("重看时只展开示例账号，不丢失当前设置页的输入和位置", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  const writes: string[] = [];
  let initialPoll = false;
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.frame() === page.mainFrame()) {
      // ChangeMonitor polls once after startup. Finish that host request before replay
      // so even a slow settings page cannot mix it with activity from the example.
      if (!initialPoll && path === "/api/changes/take" && req.method() === "POST" && req.postData() === "{}") {
        initialPoll = true;
        return route.fulfill({ json: { busy: false, items: [] } });
      }
      // Settings reads the campus route and VPN status by POST, even before the tour opens.
      if (path === "/api/webvpn/status") return route.fulfill({ json: { state: "idle" } });
      if (path === "/api/webvpn/links") return route.fulfill({ json: {} });
      if (path === "/api/settings" && req.method() === "GET") return route.fulfill({ json: {
        username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
        localDomain: "bjut.com", weightedOnly: false,
      } });
      if (req.method() === "GET") return route.continue();
    }
    writes.push(path);
    return route.abort();
  });
  await page.goto("/settings#account-my");
  const draft = page.getByLabel("MY 账号", { exact: true });
  await expect.poll(() => initialPoll, { timeout: 10_000 }).toBe(true);
  await draft.fill("unsaved-draft");
  const replay = button(page, "重看使用引导");
  await replay.click();
  await checkSpotlight(page, 0);
  await page.keyboard.press("ArrowRight");
  await checkSpotlight(page, 1);
  await expect(scene(page).getByLabel("MY 账号", { exact: true })).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(draft).toHaveValue("unsaved-draft");
  await expect(page).toHaveURL(/\/settings#account-my$/);
  await expect(replay).toBeFocused();
  expect(writes).toEqual([]);
});

test("示例加载被中断时仍可跳过，过期页面不会覆盖当前控件", async ({ page }) => {
  await page.route("**/example/network?preview=guide", route => route.abort());
  await page.goto("/example/?guide=1");
  await checkSpotlight(page, 0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(dialog(page).locator("strong")).toContainText("WebVPN");
  await page.keyboard.press("ArrowRight");
  await checkSpotlight(page, 3);
  await page.keyboard.press("ArrowLeft");
  await button(page, "跳过").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
});
