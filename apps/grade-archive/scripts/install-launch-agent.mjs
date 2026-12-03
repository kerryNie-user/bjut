import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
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
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installLocalDomain } from "./install-local-domain.mjs";
import { installWindowsService } from "./install-windows-service.mjs";
import { buildNetworkWatch } from "../../../packages/network/scripts/build-network-watch.mjs";

const label = "cn.local.grade-archive";

export function resolveStableNodePath(nodePath = process.execPath, exists = existsSync) {
  const match = nodePath.match(/^(.+)\/Cellar\/(node(?:@[^/]+)?)\/[^/]+\/bin\/node$/);
  if (match === null) return nodePath;
  const [, prefix, formula] = match;
  const candidates = formula === "node"
    ? [posix.join(prefix, "bin", "node"), posix.join(prefix, "opt", formula, "bin", "node")]
    : [posix.join(prefix, "opt", formula, "bin", "node"), posix.join(prefix, "bin", "node")];
  return candidates.find(exists) ?? nodePath;
}

// Keep the installed executable identity: a stable symlink can still change its
// target and ad-hoc signing identity after a package-manager upgrade.
export function resolveLaunchNodePath(plistPath, {
  environment = process.env,
  exists = existsSync,
  readInstalled = path => execFileSync('/usr/bin/plutil', ['-extract', 'ProgramArguments.0', 'raw', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(),
  fallback = resolveStableNodePath,
} = {}) {
  if (environment.BJUT_NODE_PATH) {
    if (!exists(environment.BJUT_NODE_PATH)) throw new Error('指定的 BJUT_NODE_PATH 不存在');
    return environment.BJUT_NODE_PATH;
  }
  try {
    const installed = readInstalled(plistPath);
    if (installed && exists(installed)) return installed;
  } catch { /* First install, or the previous runtime no longer exists. */ }
  return fallback();
}

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function createLaunchAgentPlist(nodePath, projectRoot) {
  const support = posix.join(homedir(), "Library", "Application Support", "GradeArchive");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(nodePath)}</string>
    <string>${xml(posix.join(projectRoot, "dist-server", "server", "index.js"))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(projectRoot)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>GRADE_ARCHIVE_SERVE_STATIC</key><string>1</string>
    <key>NODE_EXTRA_CA_CERTS</key><string>${xml(posix.join(projectRoot, "certificates", "globalsign-rsa-ov-ssl-ca-2018.pem"))}</string>
    <key>BJUT_NODE_PATH</key><string>${xml(nodePath)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(posix.join(support, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(posix.join(support, "server-error.log"))}</string>
</dict></plist>\n`;
}

function linkedDependencyRoot(directory, candidates) {
  if (!existsSync(directory)) return undefined;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === ".pnpm") continue;
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = resolve(dirname(path), readlinkSync(path));
      const candidate = candidates.find((modules) => target === modules || target.startsWith(`${modules}${sep}`));
      if (candidate) return candidate;
    } else if (entry.isDirectory()) {
      const candidate = linkedDependencyRoot(path, candidates);
      if (candidate) return candidate;
    }
  }
  return undefined;
}

function dependencyRoot(projectRoot) {
  let directory = resolve(projectRoot);
  const candidates = [];
  while (true) {
    const modules = join(directory, "node_modules");
    if (existsSync(join(modules, ".pnpm"))) candidates.push(modules);
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return linkedDependencyRoot(join(projectRoot, "node_modules"), candidates)
    ?? candidates[0]
    ?? join(projectRoot, "node_modules");
}

function rewriteDependencyLinks(directory, sourceModules, runtimeModules) {
  const workspaceRoot = dirname(sourceModules);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = readlinkSync(path);
      if (!isAbsolute(target)) continue;
      if (target !== sourceModules && !target.startsWith(`${sourceModules}${sep}`)) {
        if (target.startsWith(`${workspaceRoot}${sep}`)) {
          unlinkSync(path);
          continue;
        }
        throw new Error(`依赖包含外部绝对链接：${path} -> ${target}`);
      }
      unlinkSync(path);
      symlinkSync(join(runtimeModules, relative(sourceModules, target)), path);
    } else if (entry.isDirectory()) {
      rewriteDependencyLinks(path, sourceModules, runtimeModules);
    }
  }
}

function copyApplicationEntry(sourcePath, destinationPath, sourceModules, runtimeModules) {
  const entry = lstatSync(sourcePath);
  if (entry.isSymbolicLink()) {
    const target = readlinkSync(sourcePath);
    const absoluteTarget = isAbsolute(target) ? target : resolve(dirname(sourcePath), target);
    const workspaceRoot = dirname(sourceModules);
    if (absoluteTarget.startsWith(`${workspaceRoot}${sep}`) && !absoluteTarget.startsWith(`${sourceModules}${sep}`)) return;
    if (absoluteTarget !== sourceModules && !absoluteTarget.startsWith(`${sourceModules}${sep}`)) {
      throw new Error(`依赖包含外部绝对链接：${sourcePath} -> ${absoluteTarget}`);
    }
    const runtimeTarget = join(runtimeModules, relative(sourceModules, absoluteTarget));
    symlinkSync(relative(dirname(destinationPath), runtimeTarget), destinationPath);
    return;
  }
  if (entry.isDirectory()) {
    mkdirSync(destinationPath, { recursive: true });
    for (const child of readdirSync(sourcePath)) {
      copyApplicationEntry(join(sourcePath, child), join(destinationPath, child), sourceModules, runtimeModules);
    }
    return;
  }
  cpSync(sourcePath, destinationPath, { force: true });
}

function copyApplicationLinks(projectRoot, sourceModules, runtimeModules) {
  const projectModules = join(projectRoot, "node_modules");
  if (!existsSync(projectModules)) return;
  for (const entry of readdirSync(projectModules, { withFileTypes: true })) {
    if ([".pnpm", ".modules.yaml", ".package-map.json"].includes(entry.name)) continue;
    copyApplicationEntry(join(projectModules, entry.name), join(runtimeModules, entry.name), sourceModules, runtimeModules);
  }
}

export function stageRuntime(projectRoot, runtimeRoot) {
  const temporaryRoot = `${runtimeRoot}.next`;
  const sourceModules = dependencyRoot(projectRoot);
  rmSync(temporaryRoot, { recursive: true, force: true });
  mkdirSync(temporaryRoot, { recursive: true });
  for (const name of ["certificates", "dist", "dist-server"]) {
    cpSync(join(projectRoot, name), join(temporaryRoot, name), { recursive: true });
  }
  cpSync(sourceModules, join(temporaryRoot, "node_modules"), { recursive: true });
  if (sourceModules !== join(projectRoot, "node_modules")) {
    copyApplicationLinks(projectRoot, sourceModules, join(temporaryRoot, "node_modules"));
  }
  rewriteDependencyLinks(
    join(temporaryRoot, "node_modules"),
    sourceModules,
    join(runtimeRoot, "node_modules"),
  );
  cpSync(join(projectRoot, "package.json"), join(temporaryRoot, "package.json"));
  rmSync(runtimeRoot, { recursive: true, force: true });
  renameSync(temporaryRoot, runtimeRoot);
}

const legacyNetworkLabel = "cn.edu.bjut.network.autologin";

export function stageNetworkRuntime(sourceRoot, support, { buildWatch = buildNetworkWatch } = {}) {
  const runtime = join(support, "runtime");
  const temporary = `${runtime}.next`;
  const backup = `${runtime}.previous`;
  mkdirSync(support, { recursive: true, mode: 0o700 });
  rmSync(temporary, { recursive: true, force: true });
  mkdirSync(temporary, { recursive: true, mode: 0o700 });
  try {
    for (const name of ["bin", "src", "web", "package.json"]) {
      cpSync(join(sourceRoot, name), join(temporary, name), { recursive: true });
    }
    // Compilation must succeed before replacing a working network runtime.
    const watcher = buildWatch(join(support, "network-watch"));
    rmSync(backup, { recursive: true, force: true });
    const hadRuntime = existsSync(runtime);
    if (hadRuntime) renameSync(runtime, backup);
    try { renameSync(temporary, runtime); }
    catch (error) {
      if (hadRuntime) renameSync(backup, runtime);
      throw error;
    }
    rmSync(backup, { recursive: true, force: true });
    return { runtime, watcher };
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

export function disableLegacyNetworkAgent({ home = homedir(), uid = process.getuid(), run = execFileSync } = {}) {
  const service = `gui/${uid}/${legacyNetworkLabel}`;
  const plistPath = join(home, "Library", "LaunchAgents", `${legacyNetworkLabel}.plist`);
  let loaded = false;
  try {
    run("/bin/launchctl", ["print", service], { stdio: "ignore" });
    loaded = true;
  } catch (error) {
    if (![3, 113].includes(Number(error?.status))) throw error;
  }
  if (loaded) run("/bin/launchctl", ["bootout", service], { stdio: "inherit" });
  // Do not remove its registration if stopping the loaded job failed.
  rmSync(plistPath, { force: true });
  return plistPath;
}

export function installLaunchAgent(projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
  if (process.platform !== "darwin") throw new Error("launchd 安装仅支持 macOS");
  const support = join(homedir(), "Library", "Application Support", "GradeArchive");
  const runtimeRoot = join(support, "app");
  const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
  mkdirSync(support, { recursive: true });
  mkdirSync(dirname(plistPath), { recursive: true });
  const nodePath = resolveLaunchNodePath(plistPath);
  const networkSupport = join(homedir(), "Library", "Application Support", "BJUT Network");
  const networkSource = resolve(projectRoot, "..", "..", "packages", "network");
  stageNetworkRuntime(networkSource, networkSupport);
  stageRuntime(projectRoot, runtimeRoot);
  // The grade service now owns OS-event monitoring and authentication. Stop the
  // old minute-based job before starting the new owner to prevent double login.
  disableLegacyNetworkAgent();
  writeFileSync(plistPath, createLaunchAgentPlist(nodePath, runtimeRoot), "utf8");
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
  if (process.platform === "win32") {
    console.log(installWindowsService(projectRoot));
    installLocalDomain(projectRoot);
  } else {
    console.log(installLaunchAgent(projectRoot));
    installLocalDomain(projectRoot);
  }
}
