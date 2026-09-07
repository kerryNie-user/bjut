import http from "node:http";
import { Resolver } from "node:dns/promises";

import { runProcess } from "./credentials.mjs";

const CAMPUS_HOST = "wlgn.bjut.edu.cn";

export function parseDefaultInterface(output) {
  return String(output).match(/^\s*interface:\s*(\S+)\s*$/m)?.[1] ?? null;
}

export function parseIpconfigValue(output) {
  return String(output).trim().split(/\s+/)[0] || null;
}

async function checkedValue(run, args, label) {
  const result = await run("/usr/sbin/ipconfig", args);
  const value = result.code === 0 ? parseIpconfigValue(result.stdout) : null;
  if (!value) throw new Error(`无法读取物理 Wi-Fi ${label}`);
  return value;
}

export async function resolveMacCampusRoute({
  run = runProcess,
  resolver = new Resolver(),
} = {}) {
  const route = await run("/sbin/route", ["-n", "get", "default"]);
  const device = route.code === 0 ? parseDefaultInterface(route.stdout) : null;
  if (!device) throw new Error("无法识别物理 Wi-Fi 接口");

  const [localAddress, dnsServer] = await Promise.all([
    checkedValue(run, ["getifaddr", device], "地址"),
    checkedValue(run, ["getoption", device, "domain_name_server"], "DHCP DNS"),
  ]);
  resolver.setServers([dnsServer]);
  resolver.setLocalAddress(localAddress);
  const [portalAddress] = await resolver.resolve4(CAMPUS_HOST);
  if (!portalAddress) throw new Error("校园 DNS 未返回认证门户地址");
  return { localAddress, portalAddress };
}

function requestBound(target, route, init) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: route.portalAddress,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method: init.method || "GET",
      localAddress: route.localAddress,
      headers: { ...Object.fromEntries(new Headers(init.headers)), host: target.host },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), {
        status: response.statusCode,
        statusText: response.statusMessage,
        headers: response.headers,
      })));
    });
    request.on("error", reject);
    if (init.signal) {
      const abort = () => request.destroy(init.signal.reason);
      if (init.signal.aborted) abort();
      else init.signal.addEventListener("abort", abort, { once: true });
    }
    request.end();
  });
}

export async function physicalCampusFetch(url, init = {}) {
  const target = new URL(url);
  if (process.platform !== "darwin" || target.protocol !== "http:" || target.hostname !== CAMPUS_HOST) {
    throw new Error("当前请求不支持物理 Wi-Fi 直连");
  }
  return requestBound(target, await resolveMacCampusRoute(), init);
}
