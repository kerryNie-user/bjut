import { expect, test } from "@playwright/test";

test("views imported history and exposes local workflows", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "成绩总览" })).toBeVisible();
  await expect(page.getByText("最新排名")).not.toBeVisible();

  await page.getByRole("link", { name: "课程历史" }).click();
  await expect(page.getByRole("button", { name: "立即同步" })).toBeVisible();
  await expect(page.getByText(/\d+ 门课程/)).toBeVisible();

  await page.getByRole("link", { name: "设置" }).click();
  await expect(page.getByLabel("教务密码")).toHaveValue("");
});
