import http from 'node:http';

// Clash Verge's per-user Unix socket; never expose the controller or subscription secret.
export function createClashController({ socketPath = `/var/run/clash-verge-service/users/${process.getuid?.()}/verge-mihomo.sock` } = {}) {
  return (method, path, payload) => new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const request = http.request({ socketPath, path, method, headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {} }, response => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { data += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error(`Clash 控制接口失败：HTTP ${response.statusCode}`));
        try { resolve(data ? JSON.parse(data) : null); } catch { reject(new Error('Clash 控制接口响应无效')); }
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('Clash 控制接口超时')), 4000);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
    request.end(body);
  });
}
