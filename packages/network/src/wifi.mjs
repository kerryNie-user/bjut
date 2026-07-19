import { runProcess } from "./credentials.mjs";

const campusPortal = "http://wlgn.bjut.edu.cn/";

export function resolveNetwork(network, ssid) {
  const resolved = { ...network, state: network?.state ?? "unknown" };
  if (["campus", "dorm"].includes(resolved.environment)) return resolved;
  const name = ssid?.trim().toLowerCase();
  if (name === "bjut_wifi") {
    return {
      ...resolved,
      state: resolved.state === "unknown" ? "captive" : resolved.state,
      environment: "campus",
      portalUrl: resolved.portalUrl || campusPortal,
    };
  }
  return {
    ...resolved,
    environment: name?.startsWith("bjut-sushe-") ? "dorm" : "unknown",
  };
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

export async function readWifiSsid({ run = runProcess } = {}) {
  const result = await run("/usr/sbin/system_profiler", ["-json", "SPAirPortDataType"]);
  if (result.code !== 0) throw new Error(`无法读取当前 Wi-Fi 信息：${result.stderr.trim() || `退出码 ${result.code}`}`);
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("Wi-Fi 系统报告不是有效 JSON", { cause: error });
  }
  return parseWifiSsid(report);
}
