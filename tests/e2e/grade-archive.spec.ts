import { expect, test } from "@playwright/test";

test("views imported history and exposes local workflows", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("91.36", { exact: true })).toBeVisible();
  await expect(page.getByText("88.5", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "课程历史" }).click();
  await page.getByLabel("搜索课程").fill("数据结构与算法");
  await expect(page.getByText("1 门课程", { exact: true })).toBeVisible();
  await expect(page.getByText("数据结构与算法", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "同步记录" }).click();
  await expect(page.getByRole("button", { name: "立即同步" })).toBeVisible();

  await page.getByRole("link", { name: "设置" }).click();
  await expect(page.getByLabel("教务密码")).toHaveValue("");
});
