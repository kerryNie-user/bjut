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
    const editor = page.getByRole("dialog", { name: "回复" });
    const discard = async () => {
      await editor.getByRole("button", { name: "丢弃草稿" }).click();
      await editor.getByRole("button", { name: "确认丢弃" }).click();
      await expect(editor).toHaveCount(0);
    };
    await reply.last().click();
    await fits(editor);
    await expect(editor.getByLabel("收件人")).toHaveValue("zhang@example.invalid");
    await expect(editor.getByLabel("正文")).toHaveValue("");
    const preview = editor.getByRole("region", { name: "历史引用" });
    await expect(preview).toContainText("第三节的测试表格很清楚");
    await expect(preview.locator("blockquote")).toHaveCount(2);
    await fits(preview);
    await expect(editor.getByRole("button", { name: "附件", exact: true })).toBeVisible();
    await discard();
    await expect(reply.last()).toBeInViewport({ ratio: 0.99 });
    await expect(letters.getByText(/明天下午两点/)).toHaveCount(0);
    await fits(letters);
    await expect(letters.getByText(/这是新版本/)).toBeHidden();
    await page.getByText("历史引用").click();
    await expect(letters.getByText(/这是新版本/)).toBeVisible();
    expect(await frameSize(page)).toEqual(original);
    await input.fill("只回这个主题");
    await reply.first().scrollIntoViewIfNeeded();
    await reply.first().click();
    await fits(editor);
    await expect(editor.getByLabel("主题", { exact: true })).toHaveValue("Re: 课程设计报告");
    await expect(editor.getByLabel("正文")).toHaveValue("");
    await expect(preview).toContainText("请在第三节加一张");
    await expect(preview).not.toContainText(/只回这个主题|第三节的测试表格很清楚/);
    await discard();
    await expect(reply.first()).toBeInViewport({ ratio: 0.99 });
    await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
    expect(await frameSize(page)).toEqual(original);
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

test("会话中的备注按邮箱保存、重载和清除，气泡下方回复使用旧信的真实地址", async ({ page }) => {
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
    expect(data.history).toEqual([{ attribution: "2026年12月20日 09:01，张老师 <Teacher@test.invalid> 写道：", text: "初稿讨论" }]);
    expect(JSON.stringify(data)).not.toMatch(/课设指导老师|修订稿讨论|selectedReply|local-0/);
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
  await input.fill("准备给最新来信的草稿");
  const reply = button(page, "回复").first();
  await reply.scrollIntoViewIfNeeded();
  await reply.click();
  const editor = page.getByRole("dialog", { name: "回复" });
  await expect(editor.getByLabel("收件人")).toHaveValue("old@reply.invalid");
  await expect(editor.getByLabel("正文")).toHaveValue("");
  const preview = editor.getByRole("region", { name: "历史引用" });
  await expect(preview).toContainText("初稿讨论");
  await expect(preview).not.toContainText(/修订稿讨论|准备给最新来信的草稿/);
  await editor.getByLabel("正文").fill("补充上次内容");
  expect(submitted).toBe(0);
  await editor.getByRole("button", { name: "发送", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(input).toHaveValue("准备给最新来信的草稿");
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
  await expect(page.getByText("回复此封")).toHaveCount(0);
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

test("同一封回信在已发送刷新时只有一个气泡，两次独立发送都保留", async ({ page }) => {
  await mockMailbox(page);
  const receivedAt = "2027-01-01T18:41:00+08:00";
  const address = "student@example.invalid";
  const from = "老师 <teacher@example.invalid>";
  const topic = { subject: "课程报告", receivedAt, unread: false };
  let count = 0;
  let listed = 0;
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 0, mailboxes: [{ id: "box", address, unread: 0,
      inbox: { total: 1, messages: [{ ...topic, from, id: "in" }] } }],
  } }));
  await page.route("**/api/mail/send", route => {
    expect(route.request().postDataJSON().text).toBe("测试");
    return route.fulfill({ json: { sent: true, sentId: "receipt-" + ++count } });
  });
  await page.route("**/api/mail/sent", route => {
    listed = count;
    return route.fulfill({ json: { total: count, messages: Array.from({ length: count }, (_, i) =>
      ({ ...topic, from: address, to: [from], id: "remote-" + (count - i), summary: "测试" })) } });
  });
  await page.route("**/api/mail/message", route =>
    route.fulfill({ json: { text: route.request().postDataJSON().folder === "sent" ? "测试" : "请查收" } }));
  await page.goto("/mail");
  await button(page, "会话").click();
  await button(page, /^老师/).click();
  await button(page, /^课程报告/).click();
  const input = page.getByLabel("会话正文");
  const mine = page.locator(".chat-letter.is-mine");
  for (let n = 1; n <= 2; n++) {
    await input.fill("测试");
    await button(page, "发送").click();
    await expect.poll(() => listed).toBe(n);
    await expect(mine.getByText("测试", { exact: true })).toHaveCount(n);
    await expect(mine).toHaveCount(n);
    await expect(input).toHaveValue("");
  }
  await button(page, "邮件").click();
  await button(page, "已发送").click();
  await expect(page.getByRole("button", { name: /课程报告/ })).toHaveCount(2);
  expect(count).toBe(2);
});

test("收件附件在邮件和窄屏会话中可直接下载，失败不保存错误页", async ({ page }) => {
  await mockMailbox(page);
  await page.setViewportSize({ width: 360, height: 800 });
  const receivedAt = "2027-01-01T18:41:00+08:00";
  const scope = "a".repeat(64);
  const id = "b".repeat(64);
  const name = "算法设计与分析-课程资料.pdf";
  const payload = Buffer.from([37, 80, 68, 70, 45, 0, 255]);
  let requests = 0;
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 0, mailboxes: [{ id: "box", address: "student@example.invalid", unread: 0,
      contactBook: { scope, names: {} }, inbox: { total: 1, messages: [{ id: "message", receivedAt, unread: false,
        subject: "课程资料", from: "周老师 <teacher@example.invalid>" }] } }],
  } }));
  await page.route("**/api/mail/message", route => route.fulfill({ json: {
    text: "", attachmentCount: 2, attachments: [{ id, name, size: payload.length }],
  } }));
  await page.route("**/api/mail/attachment", route => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.headers()["x-csrf-token"]).toBeTruthy();
    expect(request.postDataJSON()).toEqual({ mailboxId: "box", messageId: "message", scope, attachmentId: id });
    if (!requests++) return route.fulfill({ contentType: "text/html", body: "<html>login</html>" });
    return route.fulfill({ contentType: "application/octet-stream", body: payload });
  });
  await page.goto("/mail");
  await button(page, /周老师.*课程资料/).click();
  const download = button(page, "下载附件 " + name);
  await expect(download).toBeVisible();
  await expect(page.getByText("1 个附件需在完整邮箱中查看")).toBeVisible();
  expect(requests).toBe(0);
  await download.click();
  await expect(page.getByRole("alert").filter({ hasText: "附件下载失败" })).toBeVisible();
  for (const mode of ["邮件", "会话"]) {
    if (mode === "会话") {
      await button(page, "会话").click();
      await button(page, /^周老师/).click();
      await button(page, /^课程资料/).click();
      await fits(page.locator(".chat-bubble").first());
    }
    await fits(page.locator(".mail-files").filter({ visible: true }).first());
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(file.suggestedFilename()).toBe(name);
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(await file.path())).toEqual(payload);
    await file.delete();
  }
  expect(requests).toBe(3);
});

test("回信折叠历史并隐藏末尾的发件邮箱，气泡下方回复保留原信", async ({ page }) => {
  await mockMailbox(page);
  const address = "student@example.invalid";
  const from = "周老师 <teacher@example.invalid>";
  const subject = "作业安排";
  const receivedAt = "2026-12-19T08:15:00+08:00";
  const question = "老师好，请问何时提交？";
  const answer = "下周可以提交。\n\nteacher@example.invalid";
  const original = "发件人： 学生\n发送时间： 2026-12-18 19:36\n收件人： 周老师\n主题： 作业安排\n" + question;
  const text = answer + "\n\n" + original;
  await page.route("**/api/mail", route => route.fulfill({ json: {
    checkedAt: receivedAt, unread: 0, mailboxes: [{ id: "box", address, unread: 0,
      inbox: { total: 1, messages: [{ id: "in", from, receivedAt, subject: "回复：" + subject, unread: false }] } }],
  } }));
  await page.route("**/api/mail/sent", route => route.fulfill({ json: { total: 1, messages: [{
    id: "out", from: address, to: [from], subject, receivedAt: "2026-12-18T19:36:00+08:00", unread: false,
  }] } }));
  await page.route("**/api/mail/message", route =>
    route.fulfill({ json: { text: route.request().postDataJSON().folder === "sent" ? question : text } }));
  await page.goto("/mail");
  await button(page, /周老师.*作业安排/).click();
  await expect(page.getByRole("article", { name: "邮件正文" })).toHaveText(text);
  await button(page, "会话").click();
  await button(page, /^周老师/).click();
  await button(page, /^作业安排/).click();
  const chat = page.getByRole("list", { name: "往来邮件" });
  const received = chat.locator(".chat-letter:not(.is-mine)");
  await expect(chat.getByRole("article")).toHaveCount(2);
  await expect(chat.locator(".is-mine .message-text")).toHaveText(question);
  await expect(received.locator(".chat-bubble > .message-text")).toHaveText("下周可以提交。");
  await expect(received.getByText("teacher@example.invalid", { exact: true })).toBeHidden();
  const history = received.getByText("历史引用");
  const quote = received.locator(".chat-quote .mail-quote-text");
  await expect(history).toBeVisible();
  await expect(quote).toBeHidden();
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 760 });
    await history.click();
    await expect(quote).toBeVisible();
    await expect(quote).toHaveText(question);
    await expect(received.locator(".mail-quote-author")).toHaveText("2026年12月18日 19:36，学生 写道：");
    await fits(chat);
    await history.click();
    await expect(quote).toBeHidden();
  }
  await received.getByText("邮件详情").click();
  await expect(received.getByText("teacher@example.invalid", { exact: true })).toBeVisible();
  await expect(received.getByText("回复此封")).toHaveCount(0);
  await expect(received.getByRole("button", { name: "全部回复" })).toHaveCount(0);
  const reply = received.getByRole("button", { name: "回复", exact: true });
  await expect(reply).toHaveCount(1);
  await expect(reply).toHaveAttribute("aria-haspopup", "dialog");
  await reply.click();
  const editor = page.getByRole("dialog", { name: "回复" });
  await fits(editor);
  await expect(editor.getByLabel("收件人")).toHaveValue("teacher@example.invalid");
  await expect(editor.getByLabel("正文")).toHaveValue("");
  await expect(editor.locator(".mail-quote-text")).toHaveText(["下周可以提交。", question]);
  await expect(editor.locator(".mail-quote-author").first()).toHaveText("2026年12月19日 08:15，周老师 <teacher@example.invalid> 写道：");
  await editor.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByLabel("会话正文")).toHaveValue("");
});

for (const width of [1280, 320]) {
  test("气泡下方操作在一行，多层引用与新正文分离，随信发送可以关闭 " + width, async ({ page }) => {
    await mockMailbox(page);
    await page.setViewportSize({ width, height: width === 320 ? 630 : 890 });
    const { readFile } = await import("node:fs/promises");
    const sample = JSON.parse(await readFile(new URL("../fixtures/reply-history.json", import.meta.url), "utf8"));
    const address = "student@example.invalid";
    const messages: Array<{ text: string; history?: unknown }> = [];
    let reads = 0;
    let refreshes = 0;
    await page.route("**/api/mail", route => {
      if (route.request().postDataJSON().refresh) refreshes++;
      return route.fulfill({ json: { checkedAt: sample.header.receivedAt, unread: 0,
        mailboxes: [{ id: "box", address, unread: 0, inbox: { total: 1, messages: [sample.header] } }] } });
    });
    await page.route("**/api/mail/message", route => {
      reads++;
      return route.fulfill({ json: sample.source });
    });
    await page.route("**/api/mail/send", route => {
      messages.push(route.request().postDataJSON());
      return route.fulfill({ json: { sent: true, sentId: "saved-" + messages.length } });
    });
    await page.goto("/mail");
    await button(page, /teacher@example.invalid.*作业安排/).click();
    await expect(page.getByRole("article", { name: "邮件正文" })).toContainText("下周交。");
    await button(page, "会话").click();
    await button(page, /^teacher@example.invalid/).click();
    await button(page, /^作业安排/).click();
    const row = page.locator(".chat-letter:not(.is-mine)");
    const actions = row.locator(".chat-bubble + .chat-actions");
    const buttons = actions.getByRole("button");
    await expect(buttons).toHaveText(["历史引用", "邮件详情", "回复"]);
    await fits(actions);
    await actions.scrollIntoViewIfNeeded();
    const y = await Promise.all((await buttons.all()).map(async item => (await item.boundingBox())!.y));
    expect(Math.max(...y) - Math.min(...y)).toBeLessThanOrEqual(1);
    const bubble = row.locator(".chat-bubble");
    expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual((await bubble.boundingBox())!.y + (await bubble.boundingBox())!.height - 1);
    await expect(bubble).not.toContainText(/teacher@|发件人|请完成练习|历史引用|邮件详情/);
    await button(page, "历史引用").click();
    await expect(button(page, "历史引用")).toHaveCSS("box-shadow", "none");
    await expect(row.locator(".chat-quote blockquote")).toHaveCount(2);
    await expect(row.locator(".chat-quote")).toBeVisible();
    await fits(row);
    await button(page, "邮件详情").click();
    await expect(button(page, "邮件详情")).toHaveCSS("box-shadow", "none");
    await expect(row.locator(".chat-headers")).toContainText("Re: 作业安排");
    await expect(row.locator(".chat-headers")).not.toContainText("Re: Re:");
    await button(page, "邮件").click();
    await button(page, "会话").click();
    const action = actions.getByRole("button", { name: "回复", exact: true });
    await expect(action).toBeEnabled();
    expect(reads).toBe(1);
    expect(refreshes).toBe(2);
    const editor = page.getByRole("dialog", { name: "回复" });
    for (const include of [true, false]) {
      await action.click();
      await fits(editor);
      await expect(editor.getByLabel("主题", { exact: true })).toHaveValue(sample.subject);
      await expect(editor.getByLabel("正文")).toHaveValue("");
      const preview = editor.getByRole("region", { name: "历史引用" });
      await fits(preview);
      const historyButton = preview.getByRole("button", { name: "历史引用", exact: true });
      await expect(historyButton).toHaveText("历史引用");
      await expect(historyButton).toHaveAttribute("aria-expanded", "true");
      await historyButton.hover();
      await expect(historyButton).toHaveCSS("box-shadow", "none");
      const levels = preview.locator("blockquote");
      await expect(levels).toHaveCount(3);
      await expect(preview.locator("blockquote > blockquote > blockquote")).toHaveCount(1);
      await expect(preview.locator(".mail-quote-author")).toHaveText(sample.history.map((q: { attribution: string }) => q.attribution));
      await expect(preview.locator(".mail-quote-text")).toHaveText(sample.history.map((q: { text: string }) => q.text));
      const colors = ["rgb(80, 70, 207)", "rgb(0, 126, 150)", "rgb(22, 128, 60)"];
      for (const [index, color] of colors.entries()) {
        const level = levels.nth(index);
        await expect(level).toHaveCSS("border-left-style", "solid");
        await expect(level).toHaveCSS("border-left-width", /^[23]px$/);
        await expect(level).toHaveCSS("border-left-color", color);
        await expect(level).toHaveCSS("color", color);
      }
      await editor.getByLabel("正文").fill(sample.reply);
      const toggle = editor.getByLabel("随信发送");
      await expect(toggle).toBeChecked();
      if (!include) await toggle.uncheck();
      else {
        await historyButton.click();
        await expect(historyButton).toHaveAttribute("aria-expanded", "false");
        await expect(historyButton).toHaveCSS("box-shadow", "none");
        await expect(levels.first()).toBeHidden();
      }
      await editor.getByRole("button", { name: "发送", exact: true }).click();
      await expect(editor).toHaveCount(0);
      const submitted = messages.at(-1)!;
      expect(submitted).toMatchObject({ to: ["teacher@example.invalid"], replyToId: sample.header.id,
        subject: sample.subject, text: sample.reply });
      if (include) expect(submitted.history).toEqual(sample.history);
      else expect(submitted).not.toHaveProperty("history");
    }
    expect(messages).toHaveLength(2);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/我会按时提交|下周交|请完成练习/);
  });
}

test("从已发送切到会话，同时取新收发列表，等待中的旧响应不能把旧主题带回来", async ({ page }) => {
  await mockMailbox(page);
  const address = "student@example.invalid";
  const checkedAt = "2026-12-19T10:15:00+08:00";
  const mail = (subject: string, outgoing: boolean) => ({ id: subject, subject, unread: false, receivedAt: checkedAt,
    from: outgoing ? address : "周老师 <teacher@example.invalid>", ...(outgoing && { to: ["teacher@example.invalid"] }) });
  let reads = 0;
  let queries = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let finished = false;
  await page.route("**/api/mail", route => {
    const fresh = route.request().postDataJSON().refresh;
    return route.fulfill({ json: { checkedAt, unread: 0, mailboxes: [{ id: "b", address, unread: 0,
      inbox: { total: 1, messages: [mail(fresh ? "最新来信" : "之前的来信", false)] } }] } });
  });
  await page.route("**/api/mail/sent", async route => {
    const first = ++queries === 1;
    if (first) await pending;
    await route.fulfill({ json: { total: 1, messages: [mail(first ? "之前的发信" : "最新发信", true)] } });
    if (first) finished = true;
  });
  await page.route("**/api/mail/message", route => { reads++; return route.abort(); });
  await page.goto("/mail");
  await button(page, "已发送").click();
  await expect.poll(() => queries).toBe(1);
  await button(page, "会话").click();
  try {
    await expect(button(page, /^最新来信/)).toBeVisible();
    await expect(button(page, /^最新发信/)).toBeVisible();
  } finally { release(); }
  await expect.poll(() => finished).toBe(true);
  await expect(page.getByRole("list", { name: "会话主题" }).getByRole("button")).toHaveCount(2);
  await expect(page.getByRole("list", { name: "会话主题" })).not.toContainText("之前的");
  expect(reads).toBe(0);
  expect(queries).toBe(2);
});
