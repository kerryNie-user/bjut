import { execFileSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLaunchAgentPlist, disableLegacyNetworkAgent, label } from "./macos-launch.mjs";
import { installLocalDomain, LOCAL_DOMAIN_PATHS } from "./install-local-domain.mjs";

const run = (file, ...args) => execFileSync(file, args, { encoding: "utf8", stdio: "pipe" });
const launch = (...args) => run("/bin/launchctl", ...args);
const direct = "http://127.0.0.1:4319";
const domainFile = join(LOCAL_DOMAIN_PATHS.support, "domain");

export function targetDomain(saved) {
  const domain = saved.trim().toLowerCase() || "bjut.com";
  if (domain.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)
    || /^[\d.]+$/.test(domain)) throw new Error("已安装的本地域名无效");
  return domain;
}

function loaded(service) {
  try { launch("print", service); return true; }
  catch (error) {
    if ([3, 113].includes(error.status)) return false;
    throw error;
  }
}

// bootout 返回时 launchd 可能还在清理上一个进程，同名任务要等注销完成才能注册。
export async function waitForRemoval(service, present = loaded) {
  for (let attempt = 0; attempt < 150; attempt++) {
    await delay(100);
    if (!present(service)) return;
  }
  throw new Error("旧服务尚未退出，请稍后重试");
}

async function unload(service) {
  if (!loaded(service)) return;
  launch("bootout", service);
  await waitForRemoval(service);
}

async function localOnly(domain) {
  const records = await lookup(domain, { all: true }).catch(() => []);
  return records.length > 0 && records.every(entry => entry.address === "127.0.0.1");
}

async function read(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error("本机服务尚未就绪");
  return response.text();
}

async function checkIdle() {
  // 已注册但未能启动的旧版本也可以用安装器修复。
  const [learning, runs] = await Promise.all(["learning", "sync-runs"].map(async key =>
    JSON.parse(await read(direct + "/api/" + key)))).catch(error => {
      if (error.cause?.code === "ECONNREFUSED") return [{}, []];
      throw error;
    });
  if (learning.busy || ["running", "paused", "pausing", "cancelling"].includes(learning.job?.state)
    || runs[0]?.status === "running") throw new Error("正在同步或下载，请等待任务完成后重新安装");
}

async function waitUntilReady(domain, index) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if (await localOnly(domain) && await read(direct + "/") === index &&
        await read("http://" + domain + "/") === index &&
        JSON.parse(await read("http://" + domain + "/api/health")).status === "ok") return;
    } catch { /* launchd 正在启动服务。 */ }
    await delay(300);
  }
  throw new Error("无法通过 " + domain + " 打开本机服务，请检查端口 80、4319 和代理设置");
}

// 仅替换程序文件。数据库、钥匙串、学习通目录和原有 Wi-Fi 授权工具都在替换范围外。
export async function replaceRuntime(files, staging, activate, stop) {
  const changed = [];
  try {
    for (const [source, destination] of files) {
      const backup = join(staging, "old-" + changed.length);
      const hadPrevious = existsSync(destination);
      if (hadPrevious) renameSync(destination, backup);
      changed.push({ destination, backup, hadPrevious });
      renameSync(source, destination);
    }
    await activate();
  } catch (error) {
    await stop();
    for (const { destination, backup, hadPrevious } of changed.reverse()) {
      rmSync(destination, { recursive: true, force: true });
      if (hadPrevious) renameSync(backup, destination);
    }
    throw error;
  }
}

async function install() {
  if (process.platform !== "darwin" || !process.getuid()) throw new Error("请在当前 Mac 用户下运行安装器");
  const library = join(homedir(), "Library");
  const support = join(library, "Application Support", "GradeArchive");
  const network = join(library, "Application Support", "BJUT Network");
  const agents = join(library, "LaunchAgents");
  const plist = join(agents, label + ".plist");
  const user = "gui/" + process.getuid();
  const service = user + "/" + label;
  const resources = resolve(import.meta.dirname, "..");
  const runtime = join(support, "app");
  const node = join(support, "node");
  const domain = targetDomain(existsSync(domainFile) ? readFileSync(domainFile, "utf8") : "");
  for (const folder of [support, network, agents]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(support, ".install-"));
  let installed = false;
  try {
    console.log("正在准备 BJUT 运行环境");
    run("/usr/bin/tar", "-xf", join(resources, "runtime.tar"), "-C", staging);
    copyFileSync(process.execPath, join(staging, "node"));
    const index = readFileSync(join(staging, "app/dist/index.html"), "utf8");
    writeFileSync(join(staging, "agent.plist"), createLaunchAgentPlist(node, runtime), { mode: 0o600 });
    run("/usr/bin/plutil", "-lint", join(staging, "agent.plist"));
    const files = [["app", runtime], ["node", node], ["agent.plist", plist],
      ...["runtime", "network-watch", "network-watch.sha256", "BJUT Wi-Fi.app"]
        .filter(name => name !== "BJUT Wi-Fi.app" || !existsSync(join(network, name, "Contents/MacOS/BJUTWifiHelper")))
        .map(name => ["network/" + name, join(network, name)])];
    const wasRunning = loaded(service);
    if (wasRunning) await checkIdle();
    console.log("正在配置本机地址 " + domain);
    if (!existsSync(domainFile) || !existsSync(LOCAL_DOMAIN_PATHS.helper) ||
        !loaded("system/cn.local.grade-archive-http") || !await localOnly(domain)) {
      try { installLocalDomain(resources, { allowPasswordlessChanges: false }); }
      catch { throw new Error("未能配置本地域名，请允许系统授权并检查 80 端口是否空闲"); }
    }
    console.log("正在注册登录启动项");
    if (wasRunning) {
      await checkIdle();
      await unload(service);
    }
    try {
      await replaceRuntime(files.map(([name, dest]) => [join(staging, name), dest]), staging, async () => {
        launch("enable", service);
        launch("bootstrap", user, plist);
        console.log("正在启动并检查本地服务");
        await waitUntilReady(domain, index);
        disableLegacyNetworkAgent();
      }, () => unload(service));
      installed = true;
    } catch (error) {
      if (wasRunning && !loaded(service) && existsSync(plist)) launch("bootstrap", user, plist);
      throw error;
    }
    console.log("正在打开 " + domain);
    try { run("/usr/bin/open", "http://" + domain + "/"); }
    catch { throw new Error("安装完成，请在浏览器打开 http://" + domain + "/"); }
  } finally {
    // 如果连回滚也失败，保留原文件供恢复。
    if (installed || !filesLeftForRecovery(staging)) rmSync(staging, { recursive: true, force: true });
  }
}

function filesLeftForRecovery(staging) {
  return readdirSync(staging).some(name => name.startsWith("old-"));
}

if (import.meta.main) {
  try { await install(); }
  catch (error) {
    console.error(error.message.split("\n")[0].slice(0, 250));
    process.exitCode = 1;
  }
}
