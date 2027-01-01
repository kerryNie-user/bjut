// Exercise both servers against separately seeded SQLite databases.
// Run after the release build, with all external lookups disabled.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkPublicApi } from "./public-api.mjs";
import { site, isolate } from "./native-site.mjs";
import { buildServer } from "./reference/index.ts";
import { createDatabase } from "./reference/db/database.ts";
import { CourseRepository } from "./reference/db/course-repository.ts";

const root = mkdtempSync(join(tmpdir(), "bjut-compat-"));
Object.assign(process.env, isolate(root));
const courses = Array.from({ length: 24 }, (_, n) => {
  const term = "2025-2026-" + (n < 12 ? "1" : "2");
  const category = ["专业选修课", "通识教育选修课", "未知类别", null][n % 4];
  return {
    id: "demo-" + n,
    externalId: "record-" + n,
    courseCode: "K" + n,
    name: "课程 " + n,
    termCode: term,
    termName: term,
    credits: [1, 1.5, 2, 3][n % 4],
    category,
    scoreNumeric: n === 0 ? 0 : n % 5 === 0 ? null : 60 + n,
    scoreText: n % 7 === 1 ? "通过" : null,
    inclusionStatus: ["included", "excluded", "pending", "included"][n % 4],
    inclusionSource: n % 4 === 3 ? "manual" : "rule",
    source: "jwgl",
  };
});
const db = join(root, "rust.sqlite");
function seed(path) {
  const database = createDatabase(path);
  new CourseRepository(database).upsertMany(courses);
  return database;
}
seed(db).close();
const reference = buildServer({ database: seed(":memory:"), logger: false });
let rust;
try {
  rust = await site({ root, db });
  await reference.ready();
  const { paths, operations, protectedWrites } = await checkPublicApi(rust.url);
  console.log(paths + " 条路径、" + operations + " 项方法和 " + protectedWrites + " 项写操作的来源及 CSRF 拒绝检查通过");
  const token = (await reference.inject({ method: "GET", url: "/api/session" })).json().csrfToken;
  const csrf = (await (await fetch(rust.url + "/api/session")).json()).csrfToken;
  const headers = (value) => ({
    origin: "http://127.0.0.1:4319",
    "x-csrf-token": value,
    "content-type": "application/json",
  });
  let checked = 0;
  async function compare(path, method = "GET", payload) {
    const url = "/api/" + path;
    const old = await reference.inject({ method, url, headers: payload ? headers(token) : {}, payload });
    const result = await fetch(rust.url + url, {
      method,
      headers: payload ? headers(csrf) : {},
      body: JSON.stringify(payload),
    });
    assert.equal(result.status, old.statusCode, method + " " + url + " status");
    if (result.status === 204) {
      checked++;
      return;
    }
    const actual = await result.json();
    const expected = old.json();
    if (path === "settings" && result.ok) {
      const empty = { username: "", hasPassword: false };
      assert.deepEqual(actual.accounts, { my: empty, network: empty });
      delete actual.accounts;
    }
    if (path === "learning" && expected.job.state === "idle") {
      // There is no active course query until the first selection is submitted.
      assert.equal(actual.job.concurrency, 0);
      expected.job.concurrency = 0;
    }
    if (result.ok) assert.deepEqual(actual, expected, method + " " + url);
    else if (old.json().code) assert.equal(actual.code, old.json().code, method + " " + url + " code");
    checked++;
    return actual;
  }
  for (const path of [
    "health",
    "settings",
    "dashboard",
    "courses",
    "sync-runs",
    "timetable",
    "exams",
    "timetable?term=2026-2027-2",
    "exams?term=2026-2027-2",
    "learning",
    "timetable?term=bad",
    "exams?term=bad",
  ]) {
    await compare(path);
  }
  const { owner } = await compare("grade-trial");
  const draft = {
    plans: [{ id: "plan-1", name: "模拟课程", credits: 2.5, termCode: "2026-2027-2" }],
    scores: { "plan-1": 85, "demo-3": 0, "demo-4": null },
  };
  await compare("grade-trial", "PUT", { owner, draft });
  await compare("grade-trial");
  await compare("grade-trial", "PUT", { owner: "previous-account", draft });
  await compare("grade-trial", "PUT", { owner, draft: { ...draft, scores: { "demo-3": 101 } } });
  await compare("courses/demo-2/inclusion", "PATCH", { inclusionStatus: "included" });
  await compare("settings/weighted-only", "PATCH", { weightedOnly: true });
  await compare("dashboard");
  await compare("courses");
  await compare("grade-trial");
  await compare("settings/sync", "PATCH", { syncTime: "07:01", baseUrl: "https://jwglxt.bjut.edu.cn/" });
  await compare("settings");
  await compare("learning/preferences", "POST", { libraryId: "unknown", scope: "none", concurrency: -1 });
  await compare("learning/download", "POST", { courseIds: [] });
  await compare("learning/pause", "POST", {});
  await compare("learning/resume", "POST", {});
  await compare("learning/cancel", "POST", {});
  for (const [path, method, body] of [
    ["settings/local-domain", "PATCH", { localDomain: "localhost" }],
    ["settings/weighted-only", "PATCH", { weightedOnly: "1" }],
    ["settings/sync", "PATCH", { syncTime: "28:30", baseUrl: "https://jwglxt.bjut.edu.cn/" }],
    ["learning/settings", "POST", { root: "relative" }],
    ["learning/login", "POST", { phone: "", password: "" }],
    ["learning/selection", "POST", { libraryId: "unknown", courseIds: [] }],
    ["learning/materials", "POST", {}],
    ["mail/open", "POST", {}],
    ["mail/message", "POST", {}],
    ["mail", "POST", {}],
    ["network/billing", "POST", {}],
    ["exams/sync", "POST", {}],
    ["timetable/sync", "POST", {}],
  ])
    await compare(path, method, body);
  await compare("settings");
  console.log(checked + " 项跨版本接口对照通过");
} finally {
  if (rust) await rust.close();
  await reference.close();
  rmSync(root, { recursive: true, force: true });
}
