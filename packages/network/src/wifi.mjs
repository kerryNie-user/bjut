import { readWifiHelperStatus } from "./wifi-helper.mjs";
import { runProcess } from "./credentials.mjs";
import { DORM_PORTAL_URL } from "./portals.mjs";

const campusPortal = "http://wlgn.bjut.edu.cn/";

function environmentForSsid(ssid) {
  const name = ssid?.trim().toLowerCase();
  if (name === "bjut_wifi") return "campus";
  return name?.startsWith("bjut-sushe-") ? "dorm" : "unknown";
}

export function resolveNetwork(network, ssid) {
  const resolved = { ...network, state: network?.state ?? "unknown" };
  const environment = environmentForSsid(ssid);
  if (environment !== "unknown") {
    const samePortal = resolved.environment === environment;
    return {
      ...resolved,
      // A public probe or the other gateway cannot verify this Wi-Fi's session.
      state: samePortal ? resolved.state : "captive",
      detection: samePortal ? resolved.detection : undefined,
      environment,
      portalUrl: environment === "campus" ? campusPortal : DORM_PORTAL_URL,
    };
  }
  if (["campus", "dorm"].includes(resolved.environment)) return resolved;
  return {
    ...resolved,
    environment,
  };
}

function signalDbm(network) {
  const match = String(network?.spairport_signal_noise ?? "").match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
  return match ? Number(match[1]) : Number.NEGATIVE_INFINITY;
}

export function parseWindowsWifiSsid(report) {
  for (const line of String(report).split(/\r?\n/)) {
    const match = line.match(/^\s*SSID\s*:\s*(.+?)\s*$/i);
    if (match && match[1]) return match[1];
  }
  return null;
}

export function selectWindowsBjutWifi(report) {
  const candidates = [];
  let current = null;
  for (const line of String(report).split(/\r?\n/)) {
    const ssid = line.match(/^\s*SSID\s+\d+\s*:\s*(.+?)\s*$/i)?.[1];
    if (ssid) {
      const environment = environmentForSsid(ssid);
      current = environment === "unknown" ? null : { device: null, ssid, environment, signalDbm: Number.NEGATIVE_INFINITY };
      if (current) candidates.push(current);
      continue;
    }
    const signal = line.match(/^\s*(?:Signal|信号)\s*:\s*(\d+)%/i)?.[1];
    if (current && signal) current.signalDbm = Number(signal) / 2 - 100;
  }
  return candidates.sort((left, right) => right.signalDbm - left.signalDbm)[0] ?? null;
}

export function selectBjutWifi(report) {
  const sections = report?.SPAirPortDataType;
  if (!Array.isArray(sections)) throw new Error("Wi-Fi 系统报告结构无效");
  const candidates = new Map();
  for (const section of sections) {
    for (const item of section?.spairport_airport_interfaces ?? []) {
      const device = item?._name;
      if (typeof device !== "string" || device === "") continue;
      const networks = [
        item.spairport_current_network_information,
        ...(item.spairport_airport_other_local_wireless_networks ?? []),
      ];
      for (const network of networks) {
        const ssid = network?._name;
        const environment = environmentForSsid(ssid);
        if (typeof ssid !== "string" || environment === "unknown") continue;
        const candidate = { device, ssid, environment, signalDbm: signalDbm(network) };
        const previous = candidates.get(ssid);
        if (previous === undefined || candidate.signalDbm > previous.signalDbm) candidates.set(ssid, candidate);
      }
    }
  }
  return [...candidates.values()].sort((left, right) => right.signalDbm - left.signalDbm)[0] ?? null;
}

function wifiInfo(ssid, connected) {
  if (connected === false) return { ssid: null, ssidStatus: "disconnected", connected: false };
  if (typeof ssid === "string" && /^<redacted>$/i.test(ssid.trim())) {
    return { ssid: null, ssidStatus: "restricted", connected };
  }
  if (typeof ssid === "string" && ssid.trim() !== "") {
    return { ssid, ssidStatus: "available", connected: true };
  }
  return { ssid: null, ssidStatus: "unavailable", connected };
}

export function parseWifiInfo(report) {
  const sections = report?.SPAirPortDataType;
  if (!Array.isArray(sections)) throw new Error("Wi-Fi 系统报告结构无效");
  const interfaces = sections.flatMap(section => Array.isArray(section?.spairport_airport_interfaces) ? section.spairport_airport_interfaces : []);
  const connected = interfaces.find(item => item?.spairport_status_information === "spairport_status_connected");
  if (connected) return wifiInfo(connected.spairport_current_network_information?._name, true);
  const disconnected = interfaces.some(item => ["spairport_status_not_connected", "spairport_status_off"].includes(item?.spairport_status_information));
  return wifiInfo(null, disconnected ? false : null);
}

export function parseWifiSsid(report) {
  return parseWifiInfo(report).ssid;
}

// Unlike networksetup's misleading "not associated" response when macOS hides
// names, this snapshot exposes link state and marks the SSID as redacted.
export function parseMacWifiSummary(output) {
  const value = String(output);
  if (!/^\s*InterfaceType\s*:\s*WiFi\s*$/m.test(value)) return null;
  const active = value.match(/^\s*LinkStatusActive\s*:\s*(TRUE|FALSE)\s*$/m)?.[1];
  const ssid = value.match(/^[\t ]*SSID[\t ]*:[\t ]*(.*?)[\t ]*$/m)?.[1];
  return wifiInfo(ssid, active === "TRUE" ? true : active === "FALSE" ? false : null);
}

async function readWifiReport(run, detailLevel) {
  const result = await run("/usr/sbin/system_profiler", [
    "-detailLevel",
    detailLevel,
    "-json",
    "SPAirPortDataType",
  ]);
  if (result.code !== 0) throw new Error(`无法读取当前 Wi-Fi 信息：${result.stderr.trim() || `退出码 ${result.code}`}`);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("Wi-Fi 系统报告不是有效 JSON", { cause: error });
  }
}

export async function readWifiInfo({ run = runProcess, platform = process.platform, helperReader = readWifiHelperStatus } = {}) {
  if (platform === "win32") {
    const result = await run("netsh.exe", ["wlan", "show", "interfaces"]);
    if (result.code !== 0) throw new Error(`无法读取当前 Wi-Fi 信息：${result.stderr.trim() || `退出码 ${result.code}`}`);
    const ssid = parseWindowsWifiSsid(result.stdout);
    const disconnected = /^\s*(?:State|状态)\s*:\s*(?:disconnected|已断开连接|已断开|未连接)\s*$/mi.test(result.stdout);
    return wifiInfo(ssid, disconnected ? false : null);
  }
  if (platform !== "darwin") return wifiInfo(null, null);
  const helper = await helperReader({ run, platform });
  if (helper?.authorization === "authorized" && helper.locationServicesEnabled && helper.ssid) return wifiInfo(helper.ssid, true);
  const ports = await run("/usr/sbin/networksetup", ["-listallhardwareports"]);
  const device = ports.stdout?.match(/Hardware Port: (?:Wi-Fi|AirPort)\nDevice: (\S+)/)?.[1];
  if (device) {
    const current = await run("/usr/sbin/networksetup", ["-getairportnetwork", device]);
    const ssid = current.code === 0 ? current.stdout?.match(/Current Wi-Fi Network: (.+)/)?.[1]?.trim() : null;
    if (ssid && !/^<redacted>$/i.test(ssid)) return wifiInfo(ssid, true);
    const summary = await run("/usr/sbin/ipconfig", ["getsummary", device]);
    const info = summary.code === 0 ? parseMacWifiSummary(summary.stdout) : null;
    if (info && (info.ssidStatus !== "unavailable" || info.connected !== null)) return info;
  }
  return parseWifiInfo(await readWifiReport(run, "basic"));
}

export async function readWifiSsid(options = {}) {
  return (await readWifiInfo(options)).ssid;
}

export async function findPreferredWifi({ run = runProcess, platform = process.platform } = {}) {
  if (platform === "win32") {
    const result = await run("netsh.exe", ["wlan", "show", "networks", "mode=bssid"]);
    if (result.code !== 0) throw new Error(`无法扫描 Wi-Fi：${result.stderr.trim() || `退出码 ${result.code}`}`);
    return selectWindowsBjutWifi(result.stdout);
  }
  return selectBjutWifi(await readWifiReport(run, "full"));
}

export async function connectWifi(candidate, { run = runProcess, platform = process.platform } = {}) {
  const executable = platform === "win32" ? "netsh.exe" : "/usr/sbin/networksetup";
  const args = platform === "win32"
    ? ["wlan", "connect", `name=${candidate.ssid}`, `ssid=${candidate.ssid}`]
    : ["-setairportnetwork", candidate.device, candidate.ssid];
  const result = await run(executable, args);
  if (result.code !== 0) {
    throw new Error(`无法连接 Wi-Fi ${candidate.ssid}：${result.stderr.trim() || `退出码 ${result.code}`}`);
  }
}
