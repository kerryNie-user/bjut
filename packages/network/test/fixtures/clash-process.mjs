import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ClashRecoveryJournal } from '../../src/clash-recovery.mjs';
import { installClashExitHandlers, prepareCampus } from '../../src/prepare-campus.mjs';

// Executed only as a child fixture; no real Clash controller or user state.
if (process.send) {
  const [configPath, journalPath] = process.argv.slice(2);
  installClashExitHandlers();
  setInterval(() => {}, 1000);
  const controller = async (method, path, body) => {
    if (method === 'GET') return JSON.parse(await readFile(configPath, 'utf8'));
    if (method === 'PATCH') {
      await writeFile(configPath, JSON.stringify(body));
      if (body.mode === 'direct') {
        process.send({ event: 'pause-applied' });
        await delay(100);
      }
    }
  };
  try {
    await prepareCampus({ controller, journal: new ClashRecoveryJournal(journalPath) });
    process.send({ event: 'ready' });
  } catch (error) { process.send({ event: 'operation-ended', code: error.code }); }
}
