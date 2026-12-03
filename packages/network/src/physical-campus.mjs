import http from "node:http";
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";

import { runProcess } from "./credentials.mjs";

const CAMPUS_HOST = "wlgn.bjut.edu.cn";

export function parseDefaultInterface(output) {
  return String(output).match(/^\s*interface:\s*(\S+)\s*$/m)?.[1] ?? null;
}

export function parseIpconfigValue(output) {
  return String(output).trim().split(/\s+/)[0] || null;
}

const windowsNetworkScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$wifi = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.PhysicalMediaType -eq 'Native 802.11' } | Select-Object -ExpandProperty ifIndex)
$route = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Where-Object { $wifi -contains $_.InterfaceIndex } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
if ($null -eq $route) { throw 'No active Wi-Fi adapter with an IPv4 default route' }
$address = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } | Select-Object -First 1 -ExpandProperty IPAddress
$adapter = Get-CimInstance Win32_NetworkAdapterConfiguration | Where-Object { $_.InterfaceIndex -eq $route.InterfaceIndex -and $_.IPEnabled } | Select-Object -First 1
@{localAddress=$address; dnsServers=@($adapter.DNSServerSearchOrder)} | ConvertTo-Json -Compress
`;

function parseWindowsNetwork(output) {
  const network = JSON.parse(String(output).replace(/^\uFEFF/, ""));
  const localAddress = typeof network?.localAddress === "string" && isIP(network.localAddress) === 4
    ? network.localAddress
    : null;
  const dnsServers = Array.isArray(network?.dnsServers)
    ? network.dnsServers.filter((value) => typeof value === "string" && isIP(value) === 4)
    : [];
  if (!localAddress || dnsServers.length === 0) throw new Error("无法读取 Windows 物理网络地址或 DNS");
  return { localAddress, dnsServers };
}

async function checkedValue(run, args, label) {
  const result = await run("/usr/sbin/ipconfig", args);
  const value = result.code === 0 ? parseIpconfigValue(result.stdout) : null;
  if (!value) throw new Error(`无法读取物理 Wi-Fi ${label}`);
  return value;
}

export async function resolveMacCampusRoute({
  run = runProcess,
  resolver = new Resolver({ timeout: 1500, tries: 1 }),
} = {}) {
  const hardware = await run("/usr/sbin/networksetup", ["-listallhardwareports"]);
  const wifiDevice = hardware.code === 0 ? hardware.stdout.match(/Hardware Port: (?:Wi-Fi|AirPort)\nDevice: (\S+)/)?.[1] : null;
  const route = wifiDevice ? null : await run("/sbin/route", ["-n", "get", "default"]);
  const device = wifiDevice ?? (route?.code === 0 ? parseDefaultInterface(route.stdout) : null);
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

export async function resolveWindowsCampusRoute({
  run = runProcess,
  resolver = new Resolver({ timeout: 1500, tries: 1 }),
} = {}) {
  const result = await run("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    windowsNetworkScript,
  ]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "无法识别 Windows 物理网络");
  const network = parseWindowsNetwork(result.stdout);
  resolver.setServers(network.dnsServers);
  resolver.setLocalAddress(network.localAddress);
  const [portalAddress] = await resolver.resolve4(CAMPUS_HOST);
  if (!portalAddress) throw new Error("校园 DNS 未返回认证门户地址");
  return { localAddress: network.localAddress, portalAddress };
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
  if (!["darwin", "win32"].includes(process.platform) || target.protocol !== "http:" || target.hostname !== CAMPUS_HOST) {
    throw new Error("当前请求不支持物理 Wi-Fi 直连");
  }
  const resolveRoute = process.platform === "win32" ? resolveWindowsCampusRoute : resolveMacCampusRoute;
  return requestBound(target, await resolveRoute(), init);
}
