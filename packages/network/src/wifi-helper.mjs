import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcess } from './credentials.mjs';

export const wifiHelperAppPath = join(homedir(), 'Library', 'Application Support', 'BJUT Network', 'BJUT Wi-Fi.app');

// Only LaunchServices gets spawned here. The helper needs an application session
// to receive CoreLocation's initial authorization state, even in read-only mode.
function runStatusLauncher(command, args, { signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL' });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4096); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stderr }));
  });
}

function parseSnapshot(text) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['notDetermined', 'restricted', 'denied', 'authorized', 'unknown'].includes(value.authorization)
      || typeof value.locationServicesEnabled !== 'boolean') return null;
  const ssid = value.authorization === 'authorized' && value.locationServicesEnabled
    && typeof value.ssid === 'string' && value.ssid.trim() && !/^<redacted>$/i.test(value.ssid.trim()) ? value.ssid : null;
  return { authorization: value.authorization, locationServicesEnabled: value.locationServicesEnabled, ssid };
}

// Reading status never opens the explicit authorization UI and never reuses a
// previous snapshot. Each invocation owns private files, including concurrent reads.
export async function readWifiHelperStatus({
  run = runProcess, exists = existsSync, appPath = wifiHelperAppPath, platform = process.platform,
  timeoutMs = 4500,
} = {}) {
  if (platform !== 'darwin') return null;
  if (!exists(join(appPath, 'Contents', 'MacOS', 'BJUTWifiHelper'))) return null;
  const budget = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(timeoutMs, 4500)) : 4500;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  let directory;
  try {
    directory = await mkdtemp(join(tmpdir(), 'bjut-wifi-status-'));
    await chmod(directory, 0o700);
    const stdoutPath = join(directory, 'stdout.json');
    const stderrPath = join(directory, 'stderr.log');
    for (const path of [stdoutPath, stderrPath]) {
      const file = await open(path, 'wx', 0o600);
      try { await file.chmod(0o600); }
      finally { await file.close(); }
    }
    controller.signal.throwIfAborted();
    const launch = run === runProcess ? runStatusLauncher : run;
    let launchFinished = false;
    // Consume both outcomes immediately: ending the open waiter after a valid
    // snapshot can reject its promise, and a custom runner may reject later.
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return launch('/usr/bin/open', ['-n', '-g', '-W', '-a', appPath, '--stdout', stdoutPath, '--stderr', stderrPath, '--args', '--status'], { signal: controller.signal });
    }).then(() => { launchFinished = true; }, () => { launchFinished = true; });
    while (true) {
      controller.signal.throwIfAborted();
      // If the launcher finishes during this read, perform one more read before
      // concluding there is no output; its final write may have just completed.
      const finalRead = launchFinished;
      try {
        const info = await stat(stdoutPath);
        if (!info.isFile() || info.size > 16_384) return null;
        if (info.size > 0) {
          const snapshot = parseSnapshot(await readFile(stdoutPath, 'utf8'));
          if (snapshot) return snapshot;
        }
      } catch { /* The native process may still be writing a partial JSON line. */ }
      if (finalRead) return null;
      await delay(20, undefined, { signal: controller.signal });
    }
  } catch { return null; }
  finally {
    clearTimeout(timer);
    // This only stops the open waiter; the native status process exits itself.
    // Do not recheck the signal after a complete snapshot has been accepted.
    controller.abort();
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

// Call only from an explicit user action. Opening the helper itself does not
// request permission: the native window has its own clearly labelled button.
export async function openWifiAuthorization({
  run = runProcess, exists = existsSync, appPath = wifiHelperAppPath, platform = process.platform,
} = {}) {
  if (platform !== 'darwin') throw new Error('Wi-Fi 名称授权仅支持 macOS');
  if (!exists(join(appPath, 'Contents', 'MacOS', 'BJUTWifiHelper'))) throw new Error('Wi-Fi 名称授权工具尚未安装');
  const result = await run('/usr/bin/open', ['-a', appPath, '--args', '--authorize']);
  if (result.code !== 0) throw new Error('无法打开 Wi-Fi 名称授权工具');
  return { opened: true };
}
