import { expect, test, type Locator, type Page } from "@playwright/test";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function expectPaddedButton(control: Locator) {
  const padding = /^(1[2-9]|[2-9]\d)px$/;
  await expect(control).toHaveCSS("padding-inline-start", padding);
  await expect(control).toHaveCSS("padding-inline-end", padding);
  await expect(control).toHaveCSS("border-radius", /^(?:[89]|[1-9]\d)px$/);
  expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(36);
}

test("示例模式可写信和回复，已发送内容不离开浏览器", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/**", route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await page.goto("/example/mail");
  await button(page, "写信").click();
  const dialog = page.getByRole("dialog");
  const copies = button(page, "抄送 / 密送");
  await copies.hover();
  await expectPaddedButton(copies);
  await copies.click();
  await expect(copies).toHaveAttribute("aria-expanded", "true");
  await expectPaddedButton(copies);
  await copies.click();
  await expect(dialog.getByLabel("密送")).toHaveCount(0);
  await dialog.getByLabel("收件人").fill("new@example.invalid");
  await dialog.getByLabel("主题").fill("一封新的示例信");
  await dialog.getByLabel("正文").fill("只用于本次测试");
  await dialog.getByLabel("选择附件").setInputFiles({
    name: "资料.txt", mimeType: "text/plain", buffer: Buffer.from("attachment"),
  });
  await expect(button(page, "移除 资料.txt")).toBeVisible();
  await button(page, "移除 资料.txt").click();
  await expect(button(page, "移除 资料.txt")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await button(page, "继续写信").click();
  await expect(dialog.getByLabel("正文")).toHaveValue("只用于本次测试");
  await button(page, "发送").click();
  await expect(dialog).toHaveCount(0);
  await button(page, "已发送").click();
  await page.getByRole("button", { name: /new@example.invalid.*新的示例信/ }).click();
  await expect(page.getByRole("article")).toHaveText("只用于本次测试");
  await button(page, "全部").click();
  await page.getByRole("button", { name: /校园服务.*示例邮件/ }).click();
  await button(page, "回复").click();
  await expect(dialog.getByLabel("收件人")).toHaveValue("campus@example.invalid");
  await expect(dialog.getByLabel("主题")).toHaveValue("Re: 示例邮件");
  await dialog.getByLabel("正文").fill("谢谢！");
  await button(page, "发送").click();
  await button(page, "已发送").click();
  await page.getByRole("button", { name: /campus@example.invalid.*Re: 示例邮件/ }).click();
  await expect(page.getByRole("article").locator(".message-text")).toHaveText("谢谢！");
  await expect(page.getByRole("article").locator(".mail-quote-author")).toContainText("校园服务 写道：");
  await page.reload();
  await button(page, "已发送").click();
  await expect(page.getByText("暂无已发送邮件")).toBeVisible();
  expect(requests).toEqual([]);
});

test("窄屏上附件和收件人不撑开窗口，发送失败保留草稿", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/settings", route => route.fulfill({ json: {
    username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
    localDomain: "bjut.com", weightedOnly: false,
  } }));
  const address = "mailbox-at-a-long-domain@example.invalid";
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: "2026-12-01T00:30:00Z", unread: 0,
    mailboxes: [{ id: "a", address, unread: 0, inbox: { total: 0, messages: [] } }],
  } }));
  let sent = 0;
  await page.route("**/api/mail/send", async route => {
    const payload = route.request().postDataJSON();
    expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
    expect(payload.sender).toBe(address);
    expect(payload.to).toEqual(["friend@example.invalid"]);
    expect(payload.cc).toEqual(["two@example.invalid"]);
    expect(payload.bcc).toEqual(["three@example.invalid"]);
    expect(payload.attachments[0].data).toBe("YWJj");
    sent++;
    await route.fulfill({ status: 502, json: { code: "MAIL_UNCERTAIN", message: "无法确认" } });
  });
  await page.goto("/mail");
  await button(page, "写信").click();
  const dialog = page.getByRole("dialog");
  await expectPaddedButton(button(page, "抄送 / 密送"));
  await button(page, "抄送 / 密送").click();
  const cc = dialog.getByLabel("抄送", { exact: true });
  await cc.focus();
  const initialY = (await cc.boundingBox())!.y;
  await cc.fill("two@example.invalid");
  await expect(button(page, "抄送 / 密送")).toBeDisabled();
  expect((await cc.boundingBox())!.y).toBeCloseTo(initialY, 0);
  for (const [label, value] of [["收件人","friend@example.invalid"],
    ["密送","three@example.invalid"],["主题","私密信件"],["正文","不进入页面缓存的内容"]] as const) {
    await dialog.getByLabel(label, { exact: true }).fill(value);
  }
  await dialog.getByLabel("选择附件").setInputFiles({
    name: "very-long-name-".repeat(8) + ".txt", mimeType: "text/plain", buffer: Buffer.from("abc"),
  });
  await expect(dialog.getByText(/very-long-name/)).toBeVisible();
  for (const region of [dialog, page.locator(".sheet-content")]) {
    expect(await region.evaluate(node => {
      const { scrollWidth, clientWidth } = node as { scrollWidth: number; clientWidth: number };
      return scrollWidth <= clientWidth + 1;
    })).toBe(true);
  }
  await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
  await button(page, "发送").click();
  await expect(button(page, "已确认未发出")).toBeVisible();
  await expect(button(page, "发送")).toHaveCount(0);
  await expectPaddedButton(button(page, "查看已发送"));
  await dialog.getByRole("button", { name: "关闭" }).click();
  await button(page, "继续写信").click();
  await expect(button(page, "已确认未发出")).toBeVisible();
  await expect(dialog.getByLabel("正文")).toHaveValue("不进入页面缓存的内容");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/three@example|私密信件|不进入页面缓存|very-long-name/);
  expect(sent).toBe(1);
});

test("长主题、地址和正文共享一张卡，窄屏展开后仍对齐且能回复", async ({ page }) => {
  const name = "邮箱测试";
  const address = "contact".repeat(7) + "@example.org";
  const subject = "关于课程调整的通知 " + "ABCD".repeat(22);
  const receivedAt = "2026-12-31T12:00:00Z";
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/settings", route => route.fulfill({ json: {
    username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
    localDomain: "bjut.com", weightedOnly: false,
  } }));
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 0, mailboxes: [{ id: "a", address: "me@example.org", unread: 0,
      inbox: { total: 1, messages: [{ id: "m", receivedAt, subject, from: `"${name}" <${address}>`, unread: false }] },
    }],
  } }));
  await page.route("**/api/mail/message", route => route.fulfill({ json: {
    text: "课程调整安排。", cc: ['"课程组" <group@example.org>'], replyTo: ["reply@example.org"],
  } }));
  await page.goto("/mail");
  const row = page.getByRole("button", { name: /关于课程调整的通知/ });
  await row.click();
  const body = page.getByRole("article", { name: "邮件正文" });
  const card = page.getByRole("listitem").filter({ has: body });
  await expect(body).toHaveText("课程调整安排。");
  await expect(row.getByText(name, { exact: true })).toBeVisible();
  await expect(row.getByText(address, { exact: true })).toBeVisible();
  await expect(card.getByText("课程组", { exact: true })).toBeVisible();
  await expect(card).not.toHaveCSS("box-shadow", "none");
  for (const part of [row, body]) await expect(part).toHaveCSS("box-shadow", "none");
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 680 });
    const title = await row.getByText(subject).boundingBox();
    const content = await body.boundingBox();
    expect(Math.abs(title!.x - content!.x)).toBeLessThan(1);
    expect(title!.y + title!.height).toBeLessThan(content!.y);
    expect(await card.evaluate(node => {
      const { scrollWidth, clientWidth } = node as { scrollWidth: number; clientWidth: number };
      return scrollWidth - clientWidth;
    })).toBeLessThanOrEqual(1);
  }
  await button(page, "回复").click();
  await expect(page.getByLabel("收件人", { exact: true })).toHaveValue("reply@example.org");
});
