import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createClashController } from './clash-controller.mjs';
import { DEFAULT_STATE_PATH } from './state.mjs';

export const DEFAULT_RECOVERY_PATH = join(dirname(DEFAULT_STATE_PATH), 'clash-recovery.json');

export function clashRestoreError() {
  return Object.assign(new Error('Clash 原状态恢复失败，请检查 Clash 当前的模式和 TUN 状态。'), { code: 'CLASH_RESTORE_FAILED' });
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Link a fully written, synced inode into place with O_EXCL semantics. A crash
// before publication leaves no partial journal that could hide the old state.
async function publishExclusive(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.sync();
    await handle.close();
    handle = null;
    await link(temporary, path);
  } finally {
    await handle?.close();
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export class ClashRecoveryJournal {
  constructor(path = DEFAULT_RECOVERY_PATH, { isAlive = processAlive } = {}) {
    this.path = path;
    this.isAlive = isAlive;
  }

  async locked(operation) {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const lockPath = `${this.path}.lock`;
    const lock = { ownerPid: process.pid, token: randomUUID() };
    for (let attempt = 0; ; attempt++) {
      try { await publishExclusive(lockPath, lock); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const existing = await readJson(lockPath);
        if (attempt >= 2 || (existing && this.isAlive(existing.ownerPid))) {
          throw Object.assign(new Error('另一校园认证正在处理 Clash 状态，请稍后重试。'), { code: 'CLASH_RECOVERY_BUSY' });
        }
        if ((await readJson(lockPath))?.token !== existing?.token) continue;
        await unlink(lockPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
    try { return await operation(); }
    finally {
      if ((await readJson(lockPath))?.token === lock.token) await unlink(lockPath);
    }
  }

  async capture(original) {
    return this.locked(async () => {
      const token = randomUUID();
      const record = { version: 1, ownerPid: process.pid, token, original: { mode: original.mode, tun: { enable: original.tun.enable } } };
      try { await publishExclusive(this.path, record); }
      catch (error) {
        if (error.code === 'EEXIST') throw Object.assign(new Error('Clash 尚有待恢复状态，本次未修改。'), { code: 'CLASH_RECOVERY_PENDING' });
        throw error;
      }
      return token;
    });
  }

  async clear(token) {
    await this.locked(async () => {
      const record = await readJson(this.path);
      if (record?.token === token) await unlink(this.path);
    });
  }

  async recover(controller) {
    if (!await readJson(this.path)) return { restored: false, reason: 'no_pending_recovery' };
    return this.locked(async () => {
      const record = await readJson(this.path);
      if (!record) return { restored: false, reason: 'no_pending_recovery' };
      if (record.version !== 1 || !Number.isInteger(record.ownerPid) || typeof record.token !== 'string'
          || !['rule', 'global', 'direct'].includes(record.original?.mode) || typeof record.original?.tun?.enable !== 'boolean') {
        throw clashRestoreError();
      }
      if (this.isAlive(record.ownerPid)) return { restored: false, reason: 'owner_running' };
      try {
        await controller('PATCH', '/configs', record.original);
        const current = await controller('GET', '/configs');
        if (current?.mode !== record.original.mode || current?.tun?.enable !== record.original.tun.enable) throw clashRestoreError();
        await unlink(this.path);
        return { restored: true };
      } catch { throw clashRestoreError(); }
    });
  }
}

export async function restoreClashRecovery({ controller = createClashController(), journal = new ClashRecoveryJournal() } = {}) {
  return journal.recover(controller);
}
