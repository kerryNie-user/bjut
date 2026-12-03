import { buildUrl, fetchText, parseJsonp } from "./protocol.mjs";
import { physicalCampusFetch } from "./physical-campus.mjs";

function callback(random) {
  const value = Number(random());
  return `bjut${Number.isInteger(value) && value >= 1 ? value : Math.floor(value * 100000)}`;
}

function base(portalUrl) {
  return new URL(portalUrl || "http://wlgn.bjut.edu.cn").origin;
}

async function request(path, params, { portalUrl, fetchImpl, directFetchImpl, random, directOnly }) {
  const name = callback(random);
  const url = buildUrl(base(portalUrl), path, { callback: name, ...params, v: name.slice(4) });
  try {
    const { body } = await fetchText(url, { fetchImpl: directFetchImpl });
    return { payload: parseJsonp(body), transport: "physical_wifi" };
  } catch (physicalError) {
    if (directOnly) throw physicalError;
    try {
      const { body } = await fetchText(url, { fetchImpl });
      return { payload: parseJsonp(body), transport: "system" };
    } catch (systemError) {
      throw new Error(`physical Wi-Fi: ${physicalError.message}; system: ${systemError.message}`);
    }
  }
}

export async function status({
  portalUrl = "http://wlgn.bjut.edu.cn",
  fetchImpl = fetch,
  directFetchImpl = physicalCampusFetch,
  directOnly = false,
  random = Math.random,
} = {}) {
  const { payload: response, transport } = await request(
    "/drcom/chkstatus",
    {},
    { portalUrl, fetchImpl, directFetchImpl, random, directOnly },
  );
  return { online: response.result === 1, environment: "campus", response, transport };
}

export async function login({
  portalUrl = "http://wlgn.bjut.edu.cn",
  credentials,
  fetchImpl = fetch,
  directFetchImpl = physicalCampusFetch,
  directOnly = false,
  random = Math.random,
} = {}) {
  const { payload: response, transport } = await request(
    "/drcom/login",
    {
      DDDDD: credentials.username,
      upass: credentials.password,
      "0MKKey": 123456,
      R1: "",
      R2: "",
      R3: "",
      R6: 0,
      para: "",
      v6ip: "",
      terminal_type: 1,
      lang: "zh-cn",
      jsVersion: "4.2.1",
    },
    { portalUrl, fetchImpl, directFetchImpl, random, directOnly },
  );
  const success = response.result === 1 || response.result === "ok";
  return {
    success,
    environment: "campus",
    message: response.msg ?? (success ? "登录成功" : "登录失败"),
    credentialRejected: !success && /密码|password|auth/i.test(response.msg ?? ""),
    transport,
  };
}

export async function logout({
  portalUrl = "http://wlgn.bjut.edu.cn",
  fetchImpl = fetch,
  directFetchImpl = physicalCampusFetch,
  directOnly = false,
  random = Math.random,
} = {}) {
  const { payload: response, transport } = await request(
    "/drcom/logout",
    {},
    { portalUrl, fetchImpl, directFetchImpl, random, directOnly },
  );
  const success = response.result === 1 || response.result === "ok";
  return { success, environment: "campus", message: response.msg ?? "", transport };
}
