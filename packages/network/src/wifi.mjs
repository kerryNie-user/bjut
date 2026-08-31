import { runProcess } from "./credentials.mjs";

const campusPortal = "http://wlgn.bjut.edu.cn/";

function environmentForSsid(ssid) {
  const name = ssid?.trim().toLowerCase();
  if (name === "bjut_wifi") return "campus";
  return name?.startsWith("bjut-sushe-") ? "dorm" : "unknown";
}

export function resolveNetwork(network, ssid) {
  const resolved = { ...network, state: network?.state ?? "unknown" };
  if (["campus", "dorm"].includes(resolved.environment)) return resolved;
  const environment = environmentForSsid(ssid);
  if (environment === "campus") {
    return {
      ...resolved,
      state: resolved.state === "unknown" ? "captive" : resolved.state,
      environment: "campus",
      portalUrl: resolved.portalUrl || campusPortal,
    };
  }
  return {
    ...resolved,
    environment,
  };
}

function signalDbm(network) {
  const match = String(network?.spairport_signal_noise ?? "").match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
  return match ? Number(match[1]) : Number.NEGATIVE_INFINITY;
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

export function parseWifiSsid(report) {
  const sections = report?.SPAirPortDataType;
  if (!Array.isArray(sections)) throw new Error("Wi-Fi 系统报告结构无效");
  for (const section of sections) {
    const interfaces = section?.spairport_airport_interfaces;
    if (!Array.isArray(interfaces)) continue;
    const connected = interfaces.find((item) => item?.spairport_status_information === "spairport_status_connected");
    const ssid = connected?.spairport_current_network_information?._name;
    if (typeof ssid === "string" && ssid.trim() !== "") return ssid;
  }
  return null;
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

export async function readWifiSsid({ run = runProcess } = {}) {
  return parseWifiSsid(await readWifiReport(run, "basic"));
}

export async function findPreferredWifi({ run = runProcess } = {}) {
  return selectBjutWifi(await readWifiReport(run, "full"));
}

export async function connectWifi(candidate, { run = runProcess } = {}) {
  const result = await run("/usr/sbin/networksetup", ["-setairportnetwork", candidate.device, candidate.ssid]);
  if (result.code !== 0) {
    throw new Error(`无法连接 Wi-Fi ${candidate.ssid}：${result.stderr.trim() || `退出码 ${result.code}`}`);
  }
}
