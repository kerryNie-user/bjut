import { expect, test, type Page } from "@playwright/test";

const overview = (page: Page) => page.getByRole("navigation").getByRole("link", { name: "总览", exact: true });
test("标记重复后首页只保留教务场次，考试页可撤销并恢复学习通记录", async ({ page }) => {
  await page.route("**/api/**", route => route.abort());
  await page.goto("/example/exams");
  const match = page.getByRole("button", { name: /^标记重复 / }).first();
  await expect(match).toBeVisible();
  const quiz = (await match.getAttribute("aria-label"))!.slice("标记重复 ".length);
  const rows = page.locator(".exam-table tbody tr");
  const total = await rows.count();
  await match.click();
  const target = page.getByRole("dialog").locator(".sheet-row").first();
  const title = await page.locator(".exam-table .exam-course > strong").first().innerText();
  await target.click();
  await expect(rows).toHaveCount(total);
  await expect(page.getByRole("button", { name: "查看重复标记 " + quiz })).toBeVisible();
  await overview(page).click();
  const rail = page.locator(".home-agenda");
  await expect(rail.locator(".home-exam").getByText(title, { exact: true })).toBeVisible();
  await expect(rail.locator(".home-exam").getByText(quiz, { exact: true })).toHaveCount(0);
  await rail.getByRole("link", { name: /全部考试/ }).click();
  await page.getByRole("button", { name: "查看重复标记 " + quiz }).click();
  await page.getByRole("button", { name: /^撤销与/ }).click();
  await overview(page).click();
  await expect(rail.locator(".home-exam").getByText(quiz, { exact: true })).toBeVisible();
  await expect(rail.locator(".home-exam").getByText(title, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("bjut:duplicate-exams:")))).toBe(false);
});

test("考试页和已打开的首页同步标记与撤销，刷新后仍读取原账号原学期的标记", async ({ page, context }) => {
  const termCode = "2026-2027-1";
  const checkedAt = "2026-12-28T00:00:00Z";
  const id = "a".repeat(64);
  const exam = { name: "程序设计", time: "2026-12-28 14:00-16:00", campus: "本部",
    courseCode: "demo", location: "1教301", seat: "08" };
  const data = { termCode, currentTerm: termCode, terms: [termCode], checkedAt, exams: [exam] };
  const quiz = { id, title: "期末测验", course: exam.name, courseId: null, state: "pending",
    status: "待考", at: "2026-12-28T06:00:00Z", estimated: false, direct: false };
  const fixtures: Record<string, unknown> = {
    "/api/session": { csrfToken: "b".repeat(64) },
    "/api/settings": { username: "student", hasPassword: true, syncTime: "08:30",
      baseUrl: "https://jwglxt.bjut.edu.cn/", localDomain: "bjut.com", weightedOnly: false },
    "/api/sync-runs": [],
    "/api/changes/take": { busy: false, items: [] },
    "/api/exams": data,
    "/api/exams/sync": data,
    "/api/learning": { saved: true, root: "示例", loggedIn: true, busy: false, courses: [],
      libraryId: "demo", selectedCourseIds: [], job: { state: "idle" } },
    "/api/learning/tasks": { checkedAt, items: [quiz] },
  };
  await context.addInitScript(() => {
    sessionStorage.setItem("bjut:academic-auto-blocked", "1");
    Object.defineProperty(globalThis, "EventSource", { value: undefined });
  });
  await context.route("**/api/**", r => r.fulfill({ json: fixtures[new URL(r.request().url()).pathname] ?? {} }));
  const home = await context.newPage();
  for (const tab of [page, home]) await tab.clock.setFixedTime(new Date("2026-12-28T01:00:00Z"));
  await home.goto("/");
  const rail = home.locator(".home-agenda .home-exam");
  await expect(rail).toHaveCount(2);
  await page.bringToFront();
  await page.goto("/exams");
  await page.getByRole("button", { name: "标记重复 " + quiz.title }).click();
  await page.getByRole("dialog").getByRole("button", { name: exam.name }).click();
  await expect(rail).toHaveCount(1);
  await expect(rail).toContainText(exam.location);
  await expect(rail).toContainText(exam.seat);
  const storageKey = "bjut:duplicate-exams:demo:" + termCode;
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "{}"), storageKey))
    .toEqual({ [id]: exam.name + " " + exam.time });
  await home.bringToFront();
  await home.reload();
  // The last visited page can be the other tab's /exams.
  await overview(home).click();
  await expect(rail).toHaveCount(1);
  await expect(rail).toContainText(exam.location);
  await page.bringToFront();
  await page.getByRole("button", { name: "查看重复标记 " + quiz.title }).click();
  await page.getByRole("button", { name: /^撤销与/ }).click();
  await expect(rail).toHaveCount(2);
  await expect(rail.getByText(quiz.title, { exact: true })).toBeVisible();
});
