import http from 'node:http';
import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import { runProcess } from './credentials.mjs';
import { DORM_PORTAL_URL } from './portals.mjs';

const portalHost = new URL(DORM_PORTAL_URL).hostname;
const maxBodyBytes = 1024 * 1024;
const windowsAddressScript = [
  "$ErrorActionPreference = 'Stop'",
  "$wifi = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.PhysicalMediaType -eq 'Native 802.11' } | Select-Object -ExpandProperty ifIndex)",
  "$route = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Where-Object { $wifi -contains $_.InterfaceIndex } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1",
  "if ($null -eq $route) { throw 'No active Wi-Fi route' }",
  "Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } | Select-Object -First 1 -ExpandProperty IPAddress",
].join('\n');

function commandError(result, message) {
  const detail = String(result.stderr ?? '');
  const code = /not permitted|permission denied|access.*denied/i.test(detail) ? 'EACCES' : 'NETWORK_CHANGED';
  return Object.assign(new Error(message), { code });
}

function runWithSignal(run, command, args, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const operation = run === runProcess ? new Promise((finish, fail) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL', windowsHide: true });
      let stdout = ''; let stderr = '';
      child.stdout.on('data', value => { stdout += value; });
      child.stderr.on('data', value => { stderr += value; });
      child.once('error', fail);
      child.once('close', code => finish({ code, stdout, stderr }));
    }) : Promise.resolve().then(() => run(command, args));
    operation.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
  });
}

export async function resolveDormAddress({ run = runProcess, platform = process.platform, signal = AbortSignal.timeout(5000) } = {}) {
  const execute = async (command, args) => {
    try {
      const result = await runWithSignal(run, command, args, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (signal.aborted && signal.reason?.name === 'TimeoutError') {
        throw Object.assign(new Error('读取物理 Wi-Fi 信息超时'), { code: 'WIFI_QUERY_TIMEOUT' });
      }
      throw error;
    }
  };
  let result;
  if (platform === 'darwin') {
    const hardware = await execute('/usr/sbin/networksetup', ['-listallhardwareports']);
    if (hardware.code !== 0) throw commandError(hardware, '无法读取物理 Wi-Fi 接口');
    const device = hardware.stdout.match(/Hardware Port: (?:Wi-Fi|AirPort)\r?\nDevice: (\S+)/)?.[1];
    if (!device) throw Object.assign(new Error('未找到物理 Wi-Fi 接口'), { code: 'NETWORK_CHANGED' });
    result = await execute('/usr/sbin/ipconfig', ['getifaddr', device]);
  } else if (platform === 'win32') {
    result = await execute('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsAddressScript]);
  } else {
    throw new Error('当前平台尚未实现宿舍网物理 Wi-Fi 直连');
  }
  if (result.code !== 0) throw commandError(result, '无法读取物理 Wi-Fi 地址');
  const address = String(result.stdout).trim();
  if (isIP(address) !== 4) throw Object.assign(new Error('物理 Wi-Fi 尚未获得 IPv4 地址'), { code: 'NETWORK_CHANGED' });
  return address;
}

function assertCurrentClient(target, localAddress) {
  const value = target.searchParams.get('wlan_user_ip');
  if (!value) return;
  let address = value;
  if (target.pathname.endsWith('/page/loadConfig')) address = Buffer.from(value, 'base64').toString('utf8');
  else if (target.pathname.endsWith('/online_list') && /^\d+$/.test(value)) {
    const number = Number(value);
    address = Number.isSafeInteger(number) && number <= 0xffffffff
      ? [24, 16, 8, 0].map(shift => (number >>> shift) & 255).join('.') : '';
  }
  if (address !== localAddress) {
    throw Object.assign(new Error('Wi-Fi 地址已变化，请重新检查当前连接'), { code: 'NETWORK_CHANGED' });
  }
}

function decodeBody(raw, headers) {
  const encoding = String(headers['content-encoding'] ?? '').toLowerCase();
  const options = { maxOutputLength: maxBodyBytes };
  let data = raw;
  if (encoding === 'gzip' || raw.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))) data = gunzipSync(raw, options);
  else if (encoding === 'deflate') data = inflateSync(raw, options);
  else if (encoding === 'br') data = brotliDecompressSync(raw, options);
  else if (encoding && encoding !== 'identity') throw new Error('宿舍门户响应压缩格式不受支持');
  const contentType = String(headers['content-type'] ?? 'text/plain');
  const charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? data.subarray(0, 4096).toString('latin1').match(/<meta[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1];
  if (charset) return new TextDecoder(charset).decode(data);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
  catch { return new TextDecoder('gb18030').decode(data); }
}

// The destination is an IP address; neither system DNS overrides nor proxy
// environment variables participate. Bind every request to the current Wi-Fi.
export function createPhysicalDormFetch({ run = runProcess, platform = process.platform, request = http.request } = {}) {
  return async (url, init = {}) => {
    const target = new URL(url);
    if (target.protocol !== 'http:' || target.hostname !== portalHost || target.username || target.password) {
      throw new Error('宿舍认证仅支持已确认的本地门户');
    }
    const signal = init.signal ?? AbortSignal.timeout(5000);
    signal.throwIfAborted();
    const localAddress = await resolveDormAddress({ run, platform, signal });
    signal.throwIfAborted();
    assertCurrentClient(target, localAddress);
    return new Promise((resolve, reject) => {
      let settled = false;
      let response;
      const done = (error, value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        clearTimeout(timer);
        if (error) reject(error); else resolve(value);
      };
      const req = request({
        hostname: target.hostname, port: target.port || 80,
        path: target.pathname + target.search, method: init.method || 'GET',
        localAddress, agent: false,
        headers: { ...Object.fromEntries(new Headers(init.headers)), host: target.host, 'accept-encoding': 'gzip, deflate, br' },
      }, incoming => {
        response = incoming;
        const chunks = [];
        let length = 0;
        incoming.on('data', chunk => {
          length += chunk.length;
          if (length > maxBodyBytes) req.destroy(new Error('宿舍门户响应过大'));
          else chunks.push(chunk);
        });
        incoming.on('error', error => done(error));
        incoming.on('aborted', () => done(Object.assign(new Error('宿舍门户响应中断'), { code: 'ECONNRESET' })));
        incoming.on('end', () => {
          try {
            const status = incoming.statusCode;
            const headers = new Headers(incoming.headers);
            headers.delete('content-encoding');
            headers.delete('content-length');
            headers.set('content-type', 'text/plain; charset=utf-8');
            const body = init.method === 'HEAD' || [204, 205, 304].includes(status) ? null : decodeBody(Buffer.concat(chunks), incoming.headers);
            done(null, new Response(body, { status, headers }));
          } catch (error) { done(error); }
        });
      });
      const abort = () => {
        // Settle with the cancellation reason before destroy emits ECONNRESET.
        done(signal.reason);
        req.destroy(signal.reason);
        response?.destroy(signal.reason);
      };
      const timer = setTimeout(() => req.destroy(Object.assign(new Error('宿舍门户连接超时'), { code: 'ETIMEDOUT' })), 5000);
      req.on('error', error => done(error));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      req.end();
    });
  };
}

export const physicalDormFetch = createPhysicalDormFetch();
