import { probeCampusPortal } from "./portal-probe.mjs";
import { fetchText } from "./protocol.mjs";

export const DEFAULT_PROBES = [
  "http://connectivitycheck.gstatic.com/generate_204",
  "http://captive.apple.com/hotspot-detect.html",
];

export function classifyPortal(urlValue, body = "") {
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    url = null;
  }
  const host = url?.hostname.toLowerCase() ?? "";
  const path = url?.pathname.toLowerCase() ?? "";
  const content = String(body);

  if (host === "wlgn.bjut.edu.cn" || /\/drcom\//i.test(path) || /Dr\.COMWebLoginID_1|\/drcom\/login/i.test(content)) {
    return {
      environment: "campus",
      portalUrl: url?.origin ? `${url.origin}/` : "http://wlgn.bjut.edu.cn/",
    };
  }
  if (/a79\.htm|\/eportal\/portal\//i.test(path) || /a79\.htm|authloginport\s*=|\/eportal\/portal\//i.test(content)) {
    const gateway = content.match(/v4serip\s*=\s*['"]([0-9.]+)['"]/i)?.[1];
    const portalUrl = gateway
      ? `http://${gateway}/a79.htm`
      : url?.toString() ?? "";
    return { environment: "dorm", portalUrl };
  }
  return { environment: "unknown", portalUrl: url?.toString() ?? "" };
}

export async function probeNetwork({ fetchImpl = fetch, probes = DEFAULT_PROBES, probeCampusImpl = probeCampusPortal } = {}) {
  const controller = new AbortController();
  const physical = probeCampusImpl().catch(() => null);
  let genericResult;
  const generic = probeGeneric({ fetchImpl, probes, signal: controller.signal }).then(result => {
    genericResult = result;
    return result;
  });
  const identified = result => {
    if (result?.environment && result.environment !== 'unknown') return result;
    throw new Error('尚未识别校园门户');
  };
  try {
    // A confirmed physical portal must not wait for unrelated external probes.
    const result = await Promise.any([physical.then(identified), generic.then(identified)]);
    // Finish parsing responses already available in this turn. A detected second
    // gateway takes priority; an unresponsive public probe still cannot delay us.
    await new Promise(resolve => setImmediate(resolve));
    return genericResult?.environment && genericResult.environment !== 'unknown' ? genericResult : result;
  } catch {
    return await generic;
  } finally {
    controller.abort();
  }
}

async function probeGeneric({ fetchImpl, probes, signal }) {
  const failures = [];
  try { return await Promise.any(probes.map(async probe => {
    try {
      const { response, body } = await fetchText(probe, { fetchImpl, redirect: "manual", signal });
      if (response.status === 204) return { state: "online", probe };
      if (/captive\.apple\.com/i.test(probe) && /<title>success<\/title>|\bsuccess\b/i.test(body)) {
        return { state: "online", probe };
      }
      const location = response.headers.get("location");
      if (location) {
        const target = new URL(location, probe).toString();
        const classified = classifyPortal(target, "");
        if (classified.environment !== "unknown") return { state: "captive", ...classified };
      }
      const classified = classifyPortal(response.url || probe, body);
      if (classified.environment !== "unknown") return { state: "captive", ...classified };
    } catch (error) {
      failures.push(error.message);
    }
    throw new Error("无法识别网络");
  })); } catch { /* All probes failed or returned unrecognized content. */ }
  return { state: "unknown", environment: "unknown", failures };
}
