// The public v0.10.0 router. Probe OPTIONS to test the actual Axum method
// table without exercising write handlers. Separately test CSRF rejection.
import assert from "node:assert/strict";

const contract = {
  "/api/academic/plan": "POST",
  "/api/changes/take": "POST",
  "/api/classrooms/options": "POST",
  "/api/classrooms/schedule": "POST",
  "/api/classrooms/search": "POST",
  "/api/courses": "GET",
  "/api/courses/{id}/inclusion": "PATCH",
  "/api/dashboard": "GET",
  "/api/enrollment": "GET",
  "/api/enrollment/events": "GET",
  "/api/enrollment/more": "POST",
  "/api/enrollment/search": "POST",
  "/api/enrollment/timetable": "POST",
  "/api/exams": "GET",
  "/api/exams/sync": "POST",
  "/api/github": "GET",
  "/api/github/discard": "POST",
  "/api/github/link": "POST",
  "/api/github/retry": "POST",
  "/api/github/star": "POST",
  "/api/github/unlink": "POST",
  "/api/github/wish": "POST",
  "/api/grade-trial": "GET,PUT",
  "/api/health": "GET",
  "/api/learning": "GET",
  "/api/learning/cancel": "POST",
  "/api/learning/download": "POST",
  "/api/learning/layout": "POST",
  "/api/learning/login": "POST",
  "/api/learning/materials": "GET,POST",
  "/api/learning/pause": "POST",
  "/api/learning/preferences": "POST",
  "/api/learning/reading": "POST",
  "/api/learning/reading/save": "POST",
  "/api/learning/restore": "POST",
  "/api/learning/resume": "POST",
  "/api/learning/selection": "POST",
  "/api/learning/settings": "POST",
  "/api/learning/tasks": "POST",
  "/api/learning/tasks/{kind}/{id}": "GET",
  "/api/mail": "POST",
  "/api/mail/attachment": "POST",
  "/api/mail/contact-name": "POST",
  "/api/mail/history": "POST",
  "/api/mail/launch/{key}": "GET",
  "/api/mail/message": "POST",
  "/api/mail/open": "POST",
  "/api/mail/send": "POST",
  "/api/mail/sent": "POST",
  "/api/network": "GET",
  "/api/network/billing": "POST",
  "/api/network/devices": "POST",
  "/api/network/devices/disconnect": "POST",
  "/api/network/events": "GET",
  "/api/network/login": "POST",
  "/api/network/pause": "POST",
  "/api/network/plans": "POST",
  "/api/network/plans/change": "POST",
  "/api/network/traffic": "POST",
  "/api/network/wifi-authorization": "POST",
  "/api/reminders": "GET,POST",
  "/api/reminders/test": "POST",
  "/api/session": "GET",
  "/api/settings": "GET,PUT",
  "/api/settings/credentials": "DELETE,PUT",
  "/api/settings/credentials/{service}": "DELETE,PUT",
  "/api/settings/local-domain": "PATCH",
  "/api/settings/restart": "POST",
  "/api/settings/sync": "PATCH",
  "/api/settings/weighted-only": "PATCH",
  "/api/setup": "POST",
  "/api/sync": "POST",
  "/api/sync-runs": "GET",
  "/api/sync/all": "POST",
  "/api/sync/status": "GET",
  "/api/timetable": "GET",
  "/api/timetable/sync": "POST",
  "/api/updates": "GET",
  "/api/updates/automatic": "POST",
  "/api/updates/check": "POST",
  "/api/updates/download": "POST",
  "/api/updates/install": "POST",
  "/api/updates/rollback/download": "POST",
  "/api/updates/rollback/install": "POST",
  "/api/webvpn/connect": "POST",
  "/api/webvpn/disconnect": "POST",
  "/api/webvpn/links": "POST",
  "/api/webvpn/status": "POST",
  "/api/webvpn/switch": "POST",
};

export async function checkPublicApi(base) {
  const { csrfToken } = await (await fetch(base + "/api/session")).json();
  assert.ok(typeof csrfToken === "string" && csrfToken.length > 0);
  let operations = 0;
  let protectedWrites = 0;
  for (const [path, verbs] of Object.entries(contract)) {
    const url = base + path.replace(/\{[^}]+\}/g, "example");
    const response = await fetch(url, { method: "OPTIONS", redirect: "manual" });
    assert.equal(response.status, 405, "missing route " + path);
    const allowed = (response.headers.get("allow") ?? "").split(",").map(s => s.trim()).sort();
    const methods = verbs.split(",");
    const expected = methods.includes("GET") ? [...methods, "HEAD"] : [...methods];
    assert.deepEqual(allowed, expected.sort(), path);
    await response.body?.cancel();
    operations += methods.length;
    for (const method of methods) {
      if (method === "GET") continue;
      // A failed guard must return before any endpoint can change state.
      for (const [headers, expectedCode] of [
        [{ origin: "http://127.0.0.1:4319" }, "INVALID_CSRF"],
        [{ origin: "https://untrusted.invalid", "x-csrf-token": csrfToken }, "FORBIDDEN_ORIGIN"],
      ]) {
        const denied = await fetch(url, {
          method, redirect: "manual", headers: { ...headers, "content-type": "application/json" }, body: "{",
        });
        assert.equal(denied.status, 403, method + " " + path);
        assert.equal(denied.headers.get("cache-control"), "no-store");
        assert.equal((await denied.json()).code, expectedCode);
      }
      protectedWrites++;
    }
  }
  return { paths: Object.keys(contract).length, operations, protectedWrites };
}
