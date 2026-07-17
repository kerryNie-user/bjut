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

export async function probeNetwork({ fetchImpl = fetch, probes = DEFAULT_PROBES } = {}) {
  const failures = [];
  for (const probe of probes) {
    try {
      const { response, body } = await fetchText(probe, { fetchImpl, redirect: "manual" });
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
  }
  return { state: "unknown", environment: "unknown", failures };
}
