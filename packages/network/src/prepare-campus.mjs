import { createClashController } from './clash-controller.mjs';
import { ClashRecoveryJournal, clashRestoreError } from './clash-recovery.mjs';

const preparing = new Set();
const restorations = new Set();
let stopping = false;

export function installClashExitHandlers() {
  let exiting = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => {
    if (exiting) return;
    exiting = true;
    try { await restoreActiveClashOperations(); }
    catch (error) { console.error(error.message); }
    process.exit(signal === 'SIGTERM' ? 143 : 130);
  });
}

export async function restoreActiveClashOperations() {
  stopping = true;
  // A signal can arrive during PATCH. Wait for the transaction to finish its
  // preparation/rollback before restoring, so a late PATCH cannot undo restore.
  await Promise.allSettled([...preparing]);
  const results = await Promise.allSettled([...restorations].map(restore => restore()));
  if (results.some(result => result.status === 'rejected')) throw clashRestoreError();
}

// Authentication uses the physical interface and its DHCP resolver. It therefore
// needs no system proxy/DNS writes, AppleScript, administrator prompt or app quit.
export async function prepareCampus(options = {}) {
  if (stopping) throw new Error('程序正在退出，未修改 Clash。');
  const pending = prepareOperation(options);
  preparing.add(pending);
  try { return await pending; }
  finally { preparing.delete(pending); }
}

async function prepareOperation({ controller = createClashController(), journal = new ClashRecoveryJournal() } = {}) {
  const recovery = await journal.recover(controller);
  if (recovery.reason === 'owner_running') throw new Error('另一校园认证正在处理 Clash 状态，本次未修改。');
  const original = await controller('GET', '/configs');
  if (typeof original?.tun?.enable !== 'boolean' || !['rule', 'global', 'direct'].includes(original.mode)) {
    throw new Error('无法读取 Clash 原状态，未修改网络。');
  }
  let changed = false;
  let restored = false;
  let restoring;
  let token;
  const restore = () => {
    if (!changed || restored) return Promise.resolve();
    if (restoring) return restoring;
    restoring = (async () => {
      try {
        await controller('PATCH', '/configs', { mode: original.mode, tun: { enable: original.tun.enable } });
        const current = await controller('GET', '/configs');
        if (current?.mode !== original.mode || current?.tun?.enable !== original.tun.enable) throw clashRestoreError();
        await journal.clear(token);
        restored = true;
        restorations.delete(restore);
      } catch { throw clashRestoreError(); }
      finally { restoring = null; }
    })();
    return restoring;
  };
  try {
    if (stopping) throw new Error('程序正在退出，未修改 Clash。');
    token = await journal.capture(original);
    if (stopping) {
      await journal.clear(token);
      throw new Error('程序正在退出，未修改 Clash。');
    }
    restorations.add(restore);
    changed = true; // A failed PATCH response may still have applied the change.
    await controller('PATCH', '/configs', { mode: 'direct', tun: { enable: false } });
    await controller('POST', '/cache/dns/flush');
    await controller('POST', '/cache/fakeip/flush');
    const current = await controller('GET', '/configs');
    if (current?.mode !== 'direct' || current?.tun?.enable !== false) throw new Error('Clash 暂停复核失败');
    if (stopping) {
      await restore();
      throw new Error('程序正在退出，已恢复 Clash。');
    }
    return { restore };
  } catch (error) {
    try { await restore(); }
    catch (restoreError) { throw restoreError; }
    throw error;
  }
}
