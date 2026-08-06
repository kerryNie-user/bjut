import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installLocalDomain } from "./install-local-domain.mjs";

const label = "cn.local.grade-archive";

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function createLaunchAgentPlist(nodePath, projectRoot) {
  const support = join(homedir(), "Library", "Application Support", "GradeArchive");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(nodePath)}</string>
    <string>${xml(join(projectRoot, "dist-server", "server", "index.js"))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(projectRoot)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>GRADE_ARCHIVE_SERVE_STATIC</key><string>1</string>
    <key>NODE_EXTRA_CA_CERTS</key><string>${xml(join(projectRoot, "certificates", "globalsign-rsa-ov-ssl-ca-2018.pem"))}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(join(support, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(support, "server-error.log"))}</string>
</dict></plist>\n`;
}

function rewriteDependencyLinks(directory, sourceModules, runtimeModules) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = readlinkSync(path);
      if (!isAbsolute(target)) continue;
      if (target !== sourceModules && !target.startsWith(`${sourceModules}${sep}`)) {
        throw new Error(`依赖包含外部绝对链接：${path} -> ${target}`);
      }
      unlinkSync(path);
      symlinkSync(join(runtimeModules, relative(sourceModules, target)), path);
    } else if (entry.isDirectory()) {
      rewriteDependencyLinks(path, sourceModules, runtimeModules);
    }
  }
}

export function stageRuntime(projectRoot, runtimeRoot) {
  const temporaryRoot = `${runtimeRoot}.next`;
  rmSync(temporaryRoot, { recursive: true, force: true });
  mkdirSync(temporaryRoot, { recursive: true });
  for (const name of ["certificates", "dist", "dist-server", "node_modules"]) {
    cpSync(join(projectRoot, name), join(temporaryRoot, name), { recursive: true });
  }
  rewriteDependencyLinks(
    join(temporaryRoot, "node_modules"),
    join(projectRoot, "node_modules"),
    join(runtimeRoot, "node_modules"),
  );
  cpSync(join(projectRoot, "package.json"), join(temporaryRoot, "package.json"));
  rmSync(runtimeRoot, { recursive: true, force: true });
  renameSync(temporaryRoot, runtimeRoot);
}

export function installLaunchAgent(projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
  if (process.platform !== "darwin") throw new Error("launchd 安装仅支持 macOS");
  const support = join(homedir(), "Library", "Application Support", "GradeArchive");
  const runtimeRoot = join(support, "app");
  const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  mkdirSync(support, { recursive: true });
  mkdirSync(dirname(plistPath), { recursive: true });
  stageRuntime(projectRoot, runtimeRoot);
  writeFileSync(plistPath, createLaunchAgentPlist(process.execPath, runtimeRoot), "utf8");
  const domain = `gui/${process.getuid()}`;
  try {
    execFileSync("/bin/launchctl", ["print", `${domain}/${label}`], { stdio: "ignore" });
    execFileSync("/bin/launchctl", ["bootout", domain, plistPath], { stdio: "inherit" });
  } catch (error) {
    if (error && typeof error === "object" && "status" in error && error.status !== 113) {
      const status = Number(error.status);
      if (status !== 3) throw error;
    }
  }
  execFileSync("/bin/launchctl", ["bootstrap", domain, plistPath], { stdio: "inherit" });
  return plistPath;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  console.log(installLaunchAgent(projectRoot));
  installLocalDomain(projectRoot);
}
