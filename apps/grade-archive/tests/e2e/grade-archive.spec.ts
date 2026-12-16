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
