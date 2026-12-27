import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { promisify } from "node:util";

import {
  Agent,
  fetch as undiciFetch,
  type RequestInit as UndiciRequestInit,
} from "undici";
import { z } from "zod";
import { RemoteRequestError } from "../../../src/domain/errors.js";

const execFileAsync = promisify(execFile);

type CommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<string>;

interface ResolverLike {
  setServers(servers: readonly string[]): void;
  setLocalAddress(address: string): void;
  resolve4(hostname: string): Promise<readonly string[]>;
}

export interface JwglTransport {
  request(url: string, init?: RequestInit): Promise<Response>;
  close(): Promise<void>;
}

export function parseDefaultInterface(output: string): string | null {
  return output.match(/^\s*interface:\s*(\S+)\s*$/m)?.[1] ?? null;
}

export function parseIpconfigValue(output: string): string | null {
  return output.trim().split(/\s+/)[0] || null;
}

async function runCommand(
  command: string,
  args: readonly string[],
): Promise<string> {
  const result = await execFileAsync(command, [...args], {
    encoding: "utf8",
    timeout: 8000,
    windowsHide: true,
  });
  return result.stdout;
}

async function requiredValue(
  run: CommandRunner,
  args: readonly string[],
  label: string,
): Promise<string> {
  const value = parseIpconfigValue(await run("/usr/sbin/ipconfig", args));
  if (value === null) throw new Error(`无法读取物理 Wi-Fi ${label}`);
  return value;
}

export async function resolveMacJwglRoute({
  hostname = "jwglxt.bjut.edu.cn",
  run = runCommand,
  resolver = new Resolver({ timeout: 3000, tries: 2 }),
}: {
  readonly hostname?: string;
  readonly run?: CommandRunner;
  readonly resolver?: ResolverLike;
} = {}): Promise<{ localAddress: string; remoteAddress: string }> {
  const device = parseDefaultInterface(
    await run("/sbin/route", ["-n", "get", "default"]),
  );
  if (device === null) throw new Error("无法识别物理 Wi-Fi 接口");
  const [localAddress, dnsServer] = await Promise.all([
    requiredValue(run, ["getifaddr", device], "地址"),
    requiredValue(run, ["getoption", device, "domain_name_server"], "DHCP DNS"),
  ]);
  resolver.setServers([dnsServer]);
  resolver.setLocalAddress(localAddress);
  const [remoteAddress] = await resolver.resolve4(hostname);
  if (remoteAddress === undefined)
    throw new Error("校园 DNS 未返回教务系统地址");
  return { localAddress, remoteAddress };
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

export async function resolveWindowsJwglRoute({
  hostname = "jwglxt.bjut.edu.cn",
  run = runCommand,
  resolver = new Resolver({ timeout: 3000, tries: 2 }),
}: { hostname?: string; run?: CommandRunner; resolver?: ResolverLike } = {}) {
  const output = await run("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    windowsNetworkScript,
  ]);
  const network = z
    .object({ localAddress: z.ipv4(), dnsServers: z.array(z.string()).transform(values=>values.filter(value=>z.ipv4().safeParse(value).success)).pipe(z.array(z.ipv4()).min(1)) })
    .parse(JSON.parse(output.replace(/^\uFEFF/, "")));
  resolver.setServers(network.dnsServers);
  resolver.setLocalAddress(network.localAddress);
  const [remoteAddress] = await resolver.resolve4(hostname);
  if (remoteAddress === undefined)
    throw new Error("校园 DNS 未返回教务系统地址");
  return { localAddress: network.localAddress, remoteAddress };
}

export async function createJwglTransport(
  baseUrl: string,
  platform: NodeJS.Platform = process.platform,
): Promise<JwglTransport> {
  const target = new URL(baseUrl);
  if (
    !["darwin", "win32"].includes(platform) ||
    !target.hostname.endsWith(".bjut.edu.cn")
  ) {
    return {
      request: (url, init) => fetch(url, init),
      close: async () => undefined,
    };
  }

  const route = await (
    platform === "win32" ? resolveWindowsJwglRoute : resolveMacJwglRoute
  )({ hostname: target.hostname }).catch((error: unknown) => {
    throw new RemoteRequestError(
      `无法建立教务直连：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  });
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all)
      callback(null, [{ address: route.remoteAddress, family: 4 }]);
    else callback(null, route.remoteAddress, 4);
  };
  const dispatcher = new Agent({
    connect: { localAddress: route.localAddress, lookup, timeout: 8000 },
    headersTimeout: 15000,
    bodyTimeout: 15000,
  });
  return {
    request: (url, init) =>
      undiciFetch(url, {
        ...(init as unknown as UndiciRequestInit | undefined),
        signal: init?.signal ?? AbortSignal.timeout(20000),
        dispatcher,
      }) as unknown as Promise<Response>,
    close: () => dispatcher.destroy(),
  };
}
