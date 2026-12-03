import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyPortal, probeNetwork } from "../src/discovery.mjs";

test("classifies campus and dormitory portal signals", () => {
  assert.equal(classifyPortal("http://wlgn.bjut.edu.cn/", "").environment, "campus");
  assert.equal(classifyPortal("http://10.21.221.98/a79.htm", "").environment, "dorm");
  assert.equal(
    classifyPortal("http://probe.invalid/", "var v4serip='10.21.221.98'; authloginport=801; a79.htm").environment,
    "dorm",
  );
  assert.equal(
    classifyPortal("http://probe.invalid/", "Dr.COMWebLoginID_1 /drcom/login").environment,
    "campus",
  );
});

test("reports an existing Internet connection", async () => {
  const result = await probeNetwork({ probeCampusImpl: async () => null,
    fetchImpl: async () => new Response(null, { status: 204 }),
    probes: ["http://probe.test/generate_204"],
  });
  assert.deepEqual(result, { state: "online", probe: "http://probe.test/generate_204" });
});

test("discovers a dorm portal from a redirect", async () => {
  const result = await probeNetwork({ probeCampusImpl: async () => null,
    fetchImpl: async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://10.21.221.98/a79.htm" },
      }),
    probes: ["http://probe.test/generate_204"],
  });
  assert.equal(result.state, "captive");
  assert.equal(result.environment, "dorm");
  assert.equal(result.portalUrl, "http://10.21.221.98/a79.htm");
});

test("classifies an intercepted portal document", async () => {
  const result = await probeNetwork({ probeCampusImpl: async () => null,
    fetchImpl: async () =>
      new Response("var v4serip='10.21.221.98'; authloginport=801; a79.htm", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    probes: ["http://probe.test/generate_204"],
  });
  assert.equal(result.environment, "dorm");
  assert.equal(result.portalUrl, "http://10.21.221.98/a79.htm");
});

test("a stalled first probe does not delay a successful second probe", async () => {
  const result = await probeNetwork({ probeCampusImpl: async () => null, probes: ['http://slow.test', 'http://fast.test'], fetchImpl: url => url.includes('slow') ? new Promise(() => {}) : Promise.resolve(new Response(null, { status: 204 })) });
  assert.equal(result.state, 'online');
});


test('physical portal returns immediately and cancels stalled external probes', async () => {
  let aborted = false;
  const result = await probeNetwork({
    probeCampusImpl: async () => ({ state: 'online', environment: 'campus', detection: 'physical_portal' }),
    probes: ['http://slow.test'],
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
    }),
  });
  assert.equal(result.detection, 'physical_portal');
  assert.equal(aborted, true);
});
