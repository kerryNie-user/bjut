import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });

async function fits(panel: Locator) {
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(element => {
    const node = element as { scrollWidth: number; clientWidth: number };
    return node.scrollWidth - node.clientWidth;
  })).toBeLessThanOrEqual(1);
}

async function frameSize(page: Page) {
  const frame = page.locator(".mail-chat");
  await expect(frame).toBeVisible();
  return frame.evaluate(element => {
    const { clientWidth, clientHeight } = element as { clientWidth: number; clientHeight: number };
    return [clientWidth, clientHeight];
  });
}

for (const width of [1280, 320]) {
  test("会话按联系人展开主题，切换保留草稿，可在主题内回复及新建主题 " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 620 : 760 });
    const requests: string[] = [];
    await page.route("**/api/**", route => {
      requests.push(new URL(route.request().url()).pathname);
      return route.abort();
    });
    await page.goto("/example/mail");
    await expect(button(page, "邮件")).toHaveAttribute("aria-pressed", "true");
    await button(page, "会话").click();
    await expect(page.locator(".campus-heading, .campus-summary, .campus-actions")).toHaveCount(0);
    await expect(button(page, "刷新邮箱")).toBeVisible();
    const original = await frameSize(page);
    const contacts = page.getByRole("list", { name: "联系人" });
    const topics = page.getByRole("list", { name: "会话主题" });
    await fits(contacts);
    if (width === 320) await expect(topics).toBeHidden();
    await button(page, /^张老师/).click();
    await fits(topics);
    expect(await frameSize(page)).toEqual(original);
    await expect(topics.getByRole("button")).toHaveCount(2);
    await expect(button(page, /^课程设计报告/)).toHaveAccessibleName(/1 封未读.*2 封/);
    await button(page, /^课程设计报告/).click();
    const letters = page.getByRole("list", { name: "往来邮件" });
    const input = page.getByLabel("会话正文");
    await expect(input).toBeEnabled();
    await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
    await expect(letters.getByRole("article")).toHaveCount(2);
    const reply = letters.getByRole("button", { name: "回复", exact: true });
    await expect(reply).toHaveCount(2);
    await reply.last().click();
    await expect(reply.last()).toBeInViewport({ ratio: 0.99 });
    await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
    await button(page, "取消指定回复").click();
    await expect(letters.getByText(/明天下午两点/)).toHaveCount(0);
    await fits(letters);
    await expect(letters.getByText(/这是新版本/)).toBeHidden();
    await page.getByText("历史引用").click();
    await expect(letters.getByText(/这是新版本/)).toBeVisible();
    expect(await frameSize(page)).toEqual(original);
    await input.fill("只回这个主题");
    await reply.first().scrollIntoViewIfNeeded();
    await reply.first().click();
    await expect(reply.first()).toBeInViewport({ ratio: 0.99 });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("只回这个主题");
    await expect(page.locator(".chat-selected-reply")).toHaveText(/请在第三节加一张/);
    await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
    expect(await frameSize(page)).toEqual(original);
    await button(page, "取消指定回复").click();
    await expect(input).toHaveValue("只回这个主题");
    await button(page, "全部主题").click();
    await expect(button(page, /^课程设计报告/)).toHaveText(/草稿.*只回这个主题/);
    await expect(button(page, /^课程设计报告/)).toBeFocused();
    await button(page, /^答辩时间/).click();
    await expect(input).toHaveValue("");
    expect(await frameSize(page)).toEqual(original);
    await button(page, "全部主题").click();
    await button(page, /^课程设计报告/).click();
    await expect(input).toHaveValue("只回这个主题");
    await button(page, "发送").click();
    await expect(letters.getByText("只回这个主题")).toHaveCount(1);
    await expect(letters.getByText("只回这个主题")).toBeInViewport();
    await expect(reply).toHaveCount(2);
    await expect(input).toHaveValue("");
    await button(page, "邮件").click();
    await expect(page.locator(".campus-summary")).toBeVisible();
    await expect(page.getByRole("heading", { name: "我的邮箱" })).toBeVisible();
    await button(page, "已发送").click();
    await button(page, /zhang@example.invalid.*课程设计报告/).click();
    await expect(page.getByRole("article")).toHaveText("只回这个主题");
    await button(page, "会话").click();
    await expect(letters.getByRole("article")).toHaveCount(3);
    await button(page, "全部主题").click();
    if (width === 320) await button(page, "联系人").click();
    await button(page, /^王老师/).click();
    await button(page, "新主题").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("收件人")).toHaveValue("wang@example.invalid");
    await dialog.getByLabel("主题").fill("实验室预约");
    await dialog.getByLabel("正文").fill("老师好，请问今天可以预约吗？");
    await button(page, "发送").click();
    await button(page, /^实验室预约/).click();
    await expect(letters.getByText("老师好，请问今天可以预约吗？")).toBeVisible();
    await expect(input).toBeEnabled();
    await fits(page.locator(".mail-chat"));
    await fits(page.locator(".chat-thread"));
    await fits(page.locator(".chat-compose"));
    await expect(page.getByText("wang@example.invalid", { exact: true }).filter({ visible: true })).toHaveCount(1);
    expect(requests).toEqual([]);
  });
}

test("会话中的备注按邮箱保存、重载和清除，指定回复使用旧信的真实地址", async ({ page }) => {
  await mockMailbox(page);
  await page.setViewportSize({ width: 390, height: 780 });
  const from = "张老师 <Teacher@test.invalid>";
  const messages = [
    { id: "new", from, subject: "Re: 课程设计", unread: false, receivedAt: "2026-12-21T01:01:00Z" },
    { id: "old", from, subject: "课程设计", unread: true, receivedAt: "2026-12-20T01:01:00Z" },
  ];
  const names: Record<string, string> = {};
  const personal = "me@test.invalid";
  const team = "team@test.invalid";
  const addr = "teacher@test.invalid";
  const alias = "课设指导老师";
  let edits = 0;
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: messages[0]!.receivedAt, unread: 2, mailboxes: [personal, team].map((address, index) => ({
      id: String(index), address, unread: 1, inbox: { total: 2, messages },
      contactBook: { scope: "local-" + index, names: index ? {} : names },
    })),
  } }));
  await page.route("**/api/mail/contact-name", route => {
    const data = route.request().postDataJSON();
    expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
    expect(data).toEqual({ mailbox: personal, scope: "local-0", contact: addr, name: edits ? "" : alias });
    if (data.name) names[addr] = data.name;
    else delete names[addr];
    edits++;
    return route.fulfill({ json: { name: data.name } });
  });
  await page.route("**/api/mail/message", route => {
    const { messageId } = route.request().postDataJSON();
    return route.fulfill({ json: { text: messageId === "old" ? "初稿讨论" : "修订稿讨论",
      replyTo: [messageId + "@reply.invalid"], cc: ["others@test.invalid"], readSynced: true } });
  });
  let submitted = 0;
  await page.route("**/api/mail/send", route => {
    const data = route.request().postDataJSON();
    expect(data).toMatchObject({ mailboxId: "0", sender: personal, replyToId: "old", to: ["old@reply.invalid"],
      cc: [], bcc: [], subject: "Re: 课程设计", text: "补充上次内容" });
    expect(JSON.stringify(data)).not.toMatch(/课设指导老师|初稿讨论|selectedReply|local-0/);
    submitted++;
    return route.fulfill({ json: { sent: true, sentId: "saved" } });
  });
  await page.goto("/mail");
  await button(page, "会话").click();
  await button(page, /^张老师/).click();
  await button(page, "备注").click();
  const modal = page.getByRole("dialog", { name: "联系人备注" });
  await fits(modal);
  await expect(modal).toContainText("Teacher@test.invalid");
  await modal.getByLabel("备注名称").fill(alias);
  await button(page, "保存").click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByRole("heading", { name: alias })).toBeVisible();
  await page.reload();
  await expect(button(page, /^课设指导老师/)).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/课设指导老师|contactBook|local-0/);
  const selector = page.getByRole("combobox", { name: "选择邮箱" });
  await selector.click();
  await page.getByRole("option", { name: team }).click();
  await expect(button(page, /^张老师/)).toBeVisible();
  await selector.click();
  await page.getByRole("option", { name: personal }).click();
  await button(page, /^课设指导老师/).click();
  await button(page, /^课程设计/).click();
  const input = page.getByLabel("会话正文");
  await expect(input).toBeEnabled();
  await input.fill("补充上次内容");
  const reply = button(page, "回复").first();
  await reply.scrollIntoViewIfNeeded();
  await reply.click();
  await expect(page.locator(".chat-selected-reply")).toContainText("初稿讨论");
  await expect(page.locator(".chat-route")).toContainText("old@reply.invalid");
  await expect(input).toBeFocused();
  expect(submitted).toBe(0);
  await button(page, "发送").click();
  await expect(input).toHaveValue("");
  await expect(page.locator(".chat-route")).toContainText("new@reply.invalid");
  expect(submitted).toBe(1);
  await button(page, "备注").click();
  await expect(modal.getByLabel("备注名称")).toHaveValue(alias);
  await button(page, "清除备注").click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".chat-stamp").first()).toContainText("张老师");
  await page.reload();
  await expect(button(page, /^张老师/)).toBeVisible();
  expect(edits).toBe(2);
});

async function mockMailbox(page: Page) {
  await page.addInitScript(() => sessionStorage.setItem("bjut:academic-auto-blocked", "1"));
  await page.route("**/api/**", route => route.request().method() === "GET" ? route.continue() : route.abort());
  await page.route("**/api/settings", route => route.fulfill({ json: {
    username: "student", hasPassword: true, syncTime: "08:30", baseUrl: "https://jwglxt.bjut.edu.cn/",
    localDomain: "bjut.com", weightedOnly: false,
  } }));
  await page.route("**/api/mail/sent", route => route.fulfill({ json: { total: 0, messages: [] } }));
}

test("长会话只将可见来信标为已读，滚动补读，重载只记住视图", async ({ page }) => {
  await mockMailbox(page);
  await page.setViewportSize({ width: 390, height: 740 });
  const messages = Array.from({ length: 20 }, (_, i) => ({
    id: String(20 - i), from: "张老师 <zhang@test.invalid>", subject: "Re: 进度跟踪",
    unread: true, receivedAt: new Date(Date.UTC(2026, 10, 20 - i)).toISOString(),
  }));
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: messages[0]!.receivedAt, unread: 20, mailboxes: [
      { id: "a", address: "me@test.invalid", unread: 20, inbox: { total: 20, messages } },
    ],
  } }));
  const queried: string[] = [];
  await page.route("**/api/mail/message", route => {
    const { messageId } = route.request().postDataJSON();
    queried.push(messageId);
    return route.fulfill({ json: { text: "第 " + messageId + " 次交流\n" + "测试段落\n".repeat(3), readSynced: true } });
  });
  await page.goto("/mail");
  await button(page, "会话").click();
  await button(page, /^张老师/).click();
  await expect(button(page, /^进度跟踪/)).toHaveAccessibleName(/20 封未读/);
  expect(queried).toEqual([]);
  await button(page, /^进度跟踪/).click();
  const history = page.getByRole("list", { name: "往来邮件" });
  await expect(page.getByLabel("会话正文")).toBeEnabled();
  await expect(history.getByText(/第 20 次交流/)).toBeInViewport();
  expect(queried).not.toContain("1");
  expect(queried.length).toBeLessThan(10);
  await history.hover();
  // Firefox limits each wheel gesture to roughly one viewport.
  await expect.poll(async () => {
    const top = await history.evaluate(list => (list as { scrollTop: number }).scrollTop);
    if (top > 0) await page.mouse.wheel(0, -3000);
    return top;
  }, { intervals: [50, 100, 150] }).toBe(0);
  await expect(history.getByText(/第 1 次交流/)).toBeInViewport();
  expect(new Set(queried).size).toBe(queried.length);
  await page.getByLabel("会话正文").fill("未发出的实验说明");
  await page.reload();
  await expect(button(page, "会话")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, /^张老师/)).toBeVisible();
  await expect(history).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/测试段落|未发出的实验说明/);
});

test("读取并回复早期邮件的原件，长地址不溢出，未知结果不自动重发", async ({ page }) => {
  await mockMailbox(page);
  await page.setViewportSize({ width: 320, height: 660 });
  const receivedAt = "2026-12-01T08:00:00Z";
  const teacher = "teacher".repeat(8) + "@test.invalid";
  const title = "旧的主题" + "ABC".repeat(26);
  const item = { id: "current", subject: "近期安排", receivedAt, from: "同名老师 <" + teacher + ">", unread: false };
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 1, mailboxes: [
      { id: "b", address: "me@test.invalid", unread: 1, inbox: { total: 2, messages: [item] } },
    ],
  } }));
  const url = "https://example.org/" + "resource".repeat(25);
  await page.route("**/api/mail/history", route => {
    expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ mailboxId: "b", folder: "inbox", start: 1 });
    return route.fulfill({ json: { total: 2, messages: [{ ...item, id: "old", subject: title, unread: true, pageStart: 1 }] } });
  });
  await page.route("**/api/mail/message", route => {
    expect(route.request().postDataJSON()).toEqual({ mailboxId: "b", messageId: "old", start: 1 });
    return route.fulfill({ json: { text: url, replyTo: [teacher], cc: ["copy@test.invalid"], readSynced: true } });
  });
  let submitted = 0;
  await page.route("**/api/mail/send", route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ mailboxId: "b", replyStart: 1, replyToId: "old", to: [teacher], cc: [], bcc: [],
      subject: "Re: " + title, text: "只回复发件人" });
    submitted++;
    return route.fulfill({ status: 502, json: { code: "MAIL_UNCERTAIN", message: "发送状态未知" } });
  });
  await page.goto("/mail");
  await button(page, "会话").click();
  await button(page, "加载更早邮件").click();
  await button(page, /^同名老师/).click();
  await fits(page.getByRole("list", { name: "会话主题" }));
  await button(page, /^旧的主题/).click();
  await expect(page.getByRole("link", { name: url })).toHaveAttribute("href", url);
  await page.getByText(/邮件详情/).click();
  await expect(button(page, "全部回复")).toBeVisible();
  for (const selector of [".mail-chat", ".chat-thread", ".chat-history", ".chat-bubble", ".chat-compose"]) {
    await fits(page.locator(selector));
  }
  await page.getByLabel("会话正文").fill("只回复发件人");
  await button(page, "发送").click();
  await expect(button(page, "已确认未发出")).toBeVisible();
  await expect(button(page, "发送")).toBeDisabled();
  await fits(page.locator(".chat-compose"));
  expect(submitted).toBe(1);
});
