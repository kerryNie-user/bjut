// Optionally pass a trusted baseline bjut-server executable as argv[2].
// All four starts use a fresh data directory. No background sync or real vault.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { site } from "./native-site.mjs";
import { serverBinary } from "../scripts/build-server.mjs";

const root = mkdtempSync(join(tmpdir(), "bjut-reopen-"));
const db = join(root, "grades.sqlite");
const prior = process.argv[2] ? resolve(process.argv[2]) : serverBinary();
const hash = (value) => createHash("sha256").update(value).digest("hex");

function seed() {
  const data = new DatabaseSync(db);
  try {
    data.exec("PRAGMA foreign_keys=ON; BEGIN;");
    const setting = data.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)");
    for (const [name, value] of Object.entries({
      username: "demo", login_revision: "v1", my_username: "my-example", my_revision: "v2",
      network_username: "network-example", network_revision: "v3",
      timetable_current_term: "2026-2027-1", weighted_only: "0",
      ["grade_rankings:" + hash("demo")]: JSON.stringify({
        preview: {stale: false, rows: []}, result: {stale: true, rows: []},
      }),
    })) setting.run(name, value);
    data.exec([
      "INSERT INTO courses(id,external_id,dedupe_key,course_code,name,term_code,term_name,score_numeric,credits,inclusion_status,inclusion_source,source) VALUES('c','section','k','CS','示例课','2026-2027-1','秋',0,2,'excluded','manual','jwgl')",
      "INSERT INTO sync_runs(started_at,finished_at,status) VALUES('2026-09-01','2026-09-01','succeeded')",
      "INSERT INTO timetable_terms VALUES('2026-2027-1',2026,1,'2026-09-07',16,'2026-09-01')",
      "INSERT INTO timetable_revisions VALUES(1,'2026-2027-1','2026-09-01','one','2026-09-07',16,1,1,0)",
      "INSERT INTO timetable_lessons VALUES(1,'key','示例课','CS','示例老师','一教','1','本部',1,1,2,'1周','')",
      "INSERT INTO timetable_weeks VALUES(1,'key',1)",
      "INSERT INTO timetable_periods VALUES(1,'1',1,'08:00','08:45')",
      "INSERT INTO exam_snapshots VALUES(1,'demo','2026-2027-1','2026-2027-1','[\"2026-2027-1\"]','2026-09-01','[{\"name\":\"示例课\",\"seat\":\"7\"}]')",
      "INSERT INTO learning_preferences VALUES('learner','{\"concurrency\":2}')",
      "INSERT INTO learning_selections VALUES('learner','[\"1-2\"]')",
      "INSERT INTO learning_directories VALUES('library','1-2','{\"checkedAt\":\"2026-09-01\",\"files\":[],\"sources\":{}}')",
      "INSERT INTO change_baselines VALUES('demo','courses','[]')",
      "INSERT INTO pending_changes VALUES('demo','courses','example','{}')",
      "INSERT INTO reminder_tasks VALUES('library','task',1,'示例任务')",
      "INSERT INTO reminder_receipts VALUES('receipt',1)",
      "INSERT INTO enrollment_queries VALUES('demo','2026-2027-1','{}')",
      "INSERT INTO refresh_state VALUES('demo','grades',1,2)",
      "INSERT INTO github_links(owner,github_id,login) VALUES('demo',42,'example')",
      "INSERT INTO github_wishes(id,owner,github_id,title,body,created_at,retry_at) VALUES('wish','demo',42,'示例','本机待处理',1,2)",
      "INSERT INTO mail_receipts(key,fingerprint,state) VALUES('pending','one','pending'),('sent','two','sent')",
      "INSERT INTO mail_contact_names VALUES('demo','example@test.invalid','同学')",
      "COMMIT",
    ].join(";\n"));
  } finally {
    data.close();
  }
}

function snapshot() {
  const data = new DatabaseSync(db, {readOnly: true});
  try {
    assert.equal(data.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(data.prepare("PRAGMA foreign_key_check").all(), []);
    const tables = data.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return Object.fromEntries(tables.map(({name}) => {
      assert.match(name, /^[a-z_]+$/);
      return [name, data.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all()];
    }));
  } finally {
    data.close();
  }
}

// Deliberately avoid contacting any campus service. Test extraction errors
// only on endpoints that decode Input before opening an authenticated client.
async function boundaryResponses(base) {
  const { csrfToken } = await (await fetch(base + "/api/session")).json();
  const results = {};
  const headers = { origin: "http://127.0.0.1:4319", "x-csrf-token": csrfToken, "content-type": "application/json" };
  async function sample(path, status, body) {
    const request = body === undefined ? {} : { method: "POST", headers, body };
    const r = await fetch(base + "/api/" + path, { ...request, redirect: "manual", signal: AbortSignal.timeout(5000) });
    assert.equal(r.status, status, path);
    const type = r.headers.get("content-type") ?? "";
    const cache = r.headers.get("cache-control");
    let value;
    if (type.startsWith("text/event-stream")) {
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let first = "";
      try {
        while (!first.includes("\n\n")) {
          const part = await reader.read();
          assert.ok(!part.done && first.length < 8192, path);
          first += part.value.replaceAll("\r", "");
        }
      } finally {
        await reader.cancel();
      }
      assert.ok(first.startsWith("data:"), path);
      value = JSON.parse(first.split("\n\n")[0].slice(5));
      assert.equal(r.headers.get("x-accel-buffering"), "no");
      assert.match(cache, /no-transform/);
    } else {
      assert.equal(cache, "no-store");
      const raw = await r.text();
      assert.ok(!raw.includes("untrusted-input") && !raw.includes(csrfToken), path);
      value = type.includes("application/json") ? JSON.parse(raw) : raw;
    }
    const destination = r.headers.get("location");
    const referrer = r.headers.get("referrer-policy");
    if (status === 302) {
      assert.equal(new URL(destination).origin, "https://mooc1-api.chaoxing.com");
      assert.equal(referrer, "no-referrer");
    }
    if (status === 410) assert.equal(referrer, "no-referrer");
    if (status === 400) assert.equal(value.code, "INVALID_REQUEST", path);
    results[path] = { status, type, cache, destination, referrer, value };
  }

  for (const path of [
    "academic/plan", "classrooms/options", "classrooms/search", "classrooms/schedule",
    "enrollment/search", "enrollment/more", "mail", "mail/sent", "mail/history", "mail/message",
    "learning/tasks", "learning/reading", "learning/materials", "learning/preferences",
    "network/billing", "network/devices", "network/plans", "webvpn/status", "webvpn/links",
  ]) await sample(path, 400, '{"untrusted-input":');
  for (const name of ["timetable", "exams"]) {
    await sample(name + "?term=untrusted-input", 400);
    await sample(name + "?term=2026-2027-1&term=2026-2027-2", 400);
  }
  await sample("mail/launch/expired", 410);
  for (const kind of ["work", "exam"]) await sample("learning/tasks/" + kind + "/" + "a".repeat(64), 302);
  await sample("network/events", 200);
  await sample("enrollment/events", 200);
  assert.equal(results["network/events"].value.state, "unknown");
  assert.equal(results["enrollment/events"].value.kind, "idle");
  return results;
}

async function read(binary) {
  const app = await site({ root, db, binary });
  try {
    const results = {};
    for (const name of ["courses", "dashboard", "timetable", "exams", "sync-runs", "grade-trial"]) {
      const response = await fetch(app.url + "/api/" + name);
      assert.equal(response.status, 200, name);
      results[name] = await response.json();
    }
    assert.equal(results.courses[0].scoreNumeric, 0);
    assert.equal(results.courses[0].inclusionStatus, "excluded");
    assert.equal(results.dashboard.rankings.result.stale, true);
    assert.equal(results.timetable.snapshot.lessons[0].name, "示例课");
    assert.equal(results.exams.exams[0].seat, "7");
    results.boundaries = await boundaryResponses(app.url);
    return results;
  } finally {
    await app.close();
  }
}

try {
  await (await site({ root, db, binary: prior })).close();
  seed();
  const baseline = await read(prior);
  const persisted = snapshot();
  for (const binary of [serverBinary(), prior]) {
    assert.deepEqual(await read(binary), baseline);
    assert.deepEqual(snapshot(), persisted);
  }
  console.log("数据库重开及回读通过，共核对 " + Object.keys(persisted).length + " 张表、6 个数据接口及 " +
    Object.keys(baseline.boundaries).length + " 项错误、跳转与事件流对照");
} finally {
  rmSync(root, {recursive: true, force: true});
}
