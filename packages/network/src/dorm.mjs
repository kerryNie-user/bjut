import { buildUrl, fetchText, parseJsonp } from "./protocol.mjs";

function token(random) {
  const value = Number(random());
  return String(Number.isInteger(value) && value >= 1 ? value : Math.floor(value * 100000));
}

function match(html, expression, fallback = "") {
  return String(html).match(expression)?.[1]?.trim() ?? fallback;
}

export function parseLanding(html, portalUrl) {
  const landing = new URL(portalUrl);
  const clientIp =
    match(html, /v46ip\s*=\s*['"]\s*([0-9.]+)\s*['"]/i) ||
    match(html, /ss5\s*=\s*['"]\s*([0-9.]+)\s*['"]/i);
  if (!clientIp) throw new Error("宿舍门户未提供客户端 IP");
  const port = match(html, /authloginport\s*=\s*([0-9]+)/i, "801");
  return {
    landingUrl: landing.toString(),
    origin: landing.origin,
    hostname: landing.hostname,
    eportalBase: `${landing.protocol}//${landing.hostname}:${port}`,
    clientIp,
    vlan: match(html, /vlanid\s*=\s*['"]?([0-9]+)/i, "0"),
    mac: match(html, /ss4\s*=\s*['"]([0-9a-f:-]+)['"]/i, "000000000000").replace(/[:-]/g, ""),
  };
}

async function requestJsonp(base, path, params, { fetchImpl, random }) {
  const callback = `bjut${token(random)}`;
  const url = buildUrl(base, path, { callback, ...params, v: token(random), lang: "zh" });
  const { body } = await fetchText(url, { fetchImpl });
  return parseJsonp(body);
}

export async function bootstrap({ portalUrl, fetchImpl = fetch, random = Math.random } = {}) {
  const { body: landingHtml } = await fetchText(portalUrl, { fetchImpl });
  const context = parseLanding(landingHtml, portalUrl);
  let jsVersion = "4.2.1";
  try {
    const { body } = await fetchText(new URL("/a40.js", context.origin).toString(), { fetchImpl });
    jsVersion = match(body, /jsVersion\s*=\s*['"]([^'"]+)['"]/i, jsVersion);
  } catch {
    // The known protocol version is accepted when the optional asset is unavailable.
  }
  const config = await requestJsonp(
    context.eportalBase,
    "/eportal/portal/page/loadConfig",
    {
      program_index: "",
      wlan_vlan_id: context.vlan,
      wlan_user_ip: Buffer.from(context.clientIp).toString("base64"),
      wlan_user_ipv6: "",
      wlan_user_ssid: "",
      wlan_user_areaid: "",
      wlan_ac_ip: "",
      wlan_ap_mac: context.mac,
      gw_id: context.mac,
      jsVersion: "4.X",
    },
    { fetchImpl, random },
  );
  if (config.code !== 1 || !config.data) throw new Error("宿舍门户配置加载失败");
  const configuredPort = config.data.ep_http_port || new URL(context.eportalBase).port || "801";
  return {
    ...context,
    eportalBase: `${new URL(context.eportalBase).protocol}//${context.hostname}:${configuredPort}`,
    suffix: config.data.account_suffix || "",
    loginMethod: String(config.data.login_method || "1"),
    jsVersion,
  };
}

export async function login({
  portalUrl,
  credentials,
  fetchImpl = fetch,
  random = Math.random,
} = {}) {
  const context = await bootstrap({ portalUrl, fetchImpl, random });
  const account = context.suffix && !credentials.username.endsWith(context.suffix)
    ? `${credentials.username}${context.suffix}`
    : credentials.username;
  const response = await requestJsonp(
    context.eportalBase,
    "/eportal/portal/login",
    {
      login_method: context.loginMethod,
      user_account: account,
      user_password: credentials.password,
      wlan_user_ip: context.clientIp,
      wlan_user_ipv6: "",
      wlan_user_mac: context.mac,
      wlan_ac_ip: "",
      wlan_ac_name: "",
      jsVersion: context.jsVersion,
      terminal_type: 1,
      lang: "zh-cn",
    },
    { fetchImpl, random },
  );
  const success = response.result === 1 || response.result === "ok";
  return {
    success,
    environment: "dorm",
    message: response.msg ?? (success ? "登录成功" : "登录失败"),
    credentialRejected: !success && /密码|password|auth/i.test(response.msg ?? ""),
    context,
  };
}

export async function status({ context, fetchImpl = fetch, random = Math.random } = {}) {
  const response = await requestJsonp(
    context.eportalBase,
    "/eportal/portal/online_list",
    {
      user_account: "drcom",
      user_password: "123",
      wlan_user_mac: context.mac,
      wlan_user_ip: context.clientIp,
      curr_user_ip: context.clientIp,
      jsVersion: context.jsVersion,
    },
    { fetchImpl, random },
  );
  return { online: response.result === 1 || response.result === "ok", environment: "dorm" };
}

export async function logout({ context, fetchImpl = fetch, random = Math.random } = {}) {
  const response = await requestJsonp(
    context.eportalBase,
    "/eportal/portal/logout",
    {
      login_method: context.loginMethod,
      user_account: "",
      user_password: "",
      wlan_user_ip: context.clientIp,
      wlan_user_mac: context.mac,
      jsVersion: context.jsVersion,
    },
    { fetchImpl, random },
  );
  const success = response.result === 1 || response.result === "ok";
  return { success, environment: "dorm", message: response.msg ?? "" };
}
