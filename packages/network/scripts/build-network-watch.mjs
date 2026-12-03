import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourcePath = fileURLToPath(new URL('../native/network-watch.swift', import.meta.url));
const identifier = 'cn.edu.bjut.network.watch';
const target = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13.0`;

export function buildNetworkWatch(destination) {
  if (process.platform !== 'darwin') throw new Error('网络事件监听器仅支持 macOS');
  const executable = resolve(destination);
  const marker = `${executable}.sha256`;
  const fingerprint = createHash('sha256').update(readFileSync(sourcePath)).update(identifier).update(target).digest('hex');
  if (existsSync(executable) && existsSync(marker) && readFileSync(marker, 'utf8').trim() === fingerprint) {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', executable], {stdio:'pipe'});
    return {executable, rebuilt:false};
  }
  mkdirSync(dirname(executable), {recursive:true});
  const temporary = `${executable}.next`;
  try {
    execFileSync('/usr/bin/xcrun', ['swiftc', sourcePath, '-O', '-target', target, '-o', temporary, '-framework', 'SystemConfiguration'], {stdio:'pipe'});
    execFileSync('/usr/bin/codesign', ['--force','--sign','-','--identifier',identifier,temporary], {stdio:'pipe'});
    execFileSync('/usr/bin/codesign', ['--verify','--strict',temporary], {stdio:'pipe'});
    renameSync(temporary, executable);
    writeFileSync(marker, `${fingerprint}\n`);
    return {executable, rebuilt:true};
  } finally { rmSync(temporary, {force:true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('用法：node build-network-watch.mjs /path/network-watch');
  console.log(JSON.stringify(buildNetworkWatch(process.argv[2])));
}
