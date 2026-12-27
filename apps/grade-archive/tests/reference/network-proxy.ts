import { execFileSync } from "node:child_process";

import { ProxyAgent, setGlobalDispatcher } from "undici";

const internetSettingsKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

function registryValue(name: string): string | null {
  try {
    const output = execFileSync("reg.exe", ["QUERY", internetSettingsKey, "/v", name], {
      encoding: "utf8",
      windowsHide: true,
    });
    const match = new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, "m").exec(output);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function proxyUrl(value: string): string | null {
  const https = /(?:^|;)https=([^;]+)/i.exec(value)?.[1];
  const http = /(?:^|;)http=([^;]+)/i.exec(value)?.[1];
  const address = https ?? http ?? (value.includes("=") ? null : value);
  if (address === null || address.trim().length === 0) return null;
  try {
    return new URL(address.includes("://") ? address : `http://${address}`).href;
  } catch {
    return null;
  }
}

export function configuredProxyUrl(): string | null {
  const environmentProxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
  if (environmentProxy !== undefined) return proxyUrl(environmentProxy);
  if (process.platform !== "win32" || registryValue("ProxyEnable") !== "0x1") return null;
  const proxy = registryValue("ProxyServer");
  return proxy === null ? null : proxyUrl(proxy);
}

export function configureNetworkProxy(): string | null {
  const proxy = configuredProxyUrl();
  if (proxy !== null) setGlobalDispatcher(new ProxyAgent(proxy));
  return proxy;
}
