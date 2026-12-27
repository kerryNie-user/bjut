import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourcePath = fileURLToPath(new URL('../native/wifi-helper.swift', import.meta.url));
const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const swiftTarget = architecture + '-apple-macos13.0';
const bundleIdentifier = 'cn.edu.bjut.network.wifi-helper';
const usage = 'BJUT 仅读取当前 Wi-Fi 名称，不采集、上传或保存地理位置。';
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${bundleIdentifier}</string>
<key>CFBundleExecutable</key><string>BJUTWifiHelper</string>
<key>CFBundleName</key><string>BJUT Wi-Fi</string>
<key>CFBundleDisplayName</key><string>BJUT Wi-Fi</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>2</string>
<key>LSUIElement</key><true/>
<key>CFBundleShortVersionString</key><string>1.1</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSLocationUsageDescription</key><string>${usage}</string>
<key>NSLocationWhenInUseUsageDescription</key><string>${usage}</string>
</dict></plist>
`;

export function buildWifiHelper(destination) {
  if (process.platform !== 'darwin') throw new Error('Wi-Fi 名称授权工具仅支持 macOS');
  const target = resolve(destination);
  if (!target.endsWith('.app')) throw new Error('目标路径必须是 .app');
  const fingerprint = createHash('sha256').update(readFileSync(sourcePath)).update(plist).update(swiftTarget).digest('hex');
  const marker = join(target, 'Contents', 'Resources', 'build.sha256');
  const executable = join(target, 'Contents', 'MacOS', 'BJUTWifiHelper');
  if (existsSync(marker) && existsSync(executable) && readFileSync(marker, 'utf8').trim() === fingerprint) {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', target], {stdio:'pipe'});
    return { appPath: target, executable, rebuilt: false };
  }
  const temporary = `${target}.next.app`;
  mkdirSync(dirname(target), {recursive:true});
  rmSync(temporary, {recursive:true,force:true});
  mkdirSync(join(temporary, 'Contents', 'MacOS'), {recursive:true});
  mkdirSync(join(temporary, 'Contents', 'Resources'), {recursive:true});
  try {
    writeFileSync(join(temporary, 'Contents', 'Info.plist'), plist);
    writeFileSync(join(temporary, 'Contents', 'Resources', 'build.sha256'), `${fingerprint}\n`);
    execFileSync('/usr/bin/xcrun', ['swiftc', sourcePath, '-O', '-target', swiftTarget, '-o', join(temporary, 'Contents', 'MacOS', 'BJUTWifiHelper'), '-framework', 'AppKit', '-framework', 'CoreLocation', '-framework', 'CoreWLAN'], {stdio:'pipe'});
    execFileSync('/usr/bin/codesign', ['--force','--sign','-','--identifier',bundleIdentifier,temporary], {stdio:'pipe'});
    execFileSync('/usr/bin/codesign', ['--verify','--strict',temporary], {stdio:'pipe'});
    // Compilation and signature verification finish before replacing an old build.
    rmSync(target, {recursive:true,force:true});
    renameSync(temporary,target);
    return {appPath:target,executable,rebuilt:true};
  } finally { rmSync(temporary,{recursive:true,force:true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('用法：node build-wifi-helper.mjs /path/BJUT-WiFi.app');
  console.log(JSON.stringify(buildWifiHelper(process.argv[2])));
}
