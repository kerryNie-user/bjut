import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { buildNetworkWatch } from "../../../packages/network/scripts/build-network-watch.mjs";
import { buildWifiHelper } from "../../../packages/network/scripts/build-wifi-helper.mjs";

const project = resolve(import.meta.dirname, "..");
const network = resolve(project, "../../packages/network");
const output = resolve(project, "../../outputs/release");
const manifest = JSON.parse(readFileSync(join(project, "package.json")));
const version = manifest.version;
const name = "BJUT-" + version + "-macOS-" + process.arch;
const target = (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macos13.5";
const run = (cmd, args, cwd = project, env = {}) => execFileSync(cmd, args, {
  cwd, stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1", MACOSX_DEPLOYMENT_TARGET: "13.5", ...env },
});
const copy = (from, to) => cpSync(from, to, { recursive: true, filter: file =>
  ![".DS_Store", ".git", ".github", "test", "tests", "benchmarks", "node_modules"].includes(basename(file)) &&
  !/\.(?:map|log|sqlite|test\.[jt]s)$/.test(file) });

// 前端已打进 dist。只从锁定的生产依赖中复制服务端运行所需的包，保留嵌套版本及许可证。
function dependencies(work, app) {
  const folder = join(work, "deps");
  mkdirSync(folder);
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"]) copyFileSync(join(project, file), join(folder, file));
  run("pnpm", ["install", "--prod", "--ignore-scripts", "--frozen-lockfile", "--prefer-offline", "--config.node-linker=hoisted"], folder);
  const seen = new Set();
  function include(parent, name, optional = false) {
    let dir = parent;
    while (!existsSync(join(dir, "node_modules", name, "package.json"))) {
      if (dir === folder) {
        if (optional) return;
        throw new Error("缺少运行依赖 " + name);
      }
      dir = dirname(dir);
    }
    const src = join(dir, "node_modules", name);
    if (seen.has(src)) return;
    seen.add(src);
    const info = JSON.parse(readFileSync(join(src, "package.json")));
    copy(src, join(app, relative(folder, src)));
    for (const key of Object.keys(info.dependencies ?? {})) include(src, key);
    for (const key of Object.keys({ ...info.peerDependencies, ...info.optionalDependencies })) include(src, key, true);
  }
  for (const key of ["@fastify/static", "cheerio", "fastify", "undici", "zod"]) include(folder, key);
  console.log("服务端依赖", seen.size);
}

function buildPayload(work, resources) {
  const payload = join(work, "payload");
  const app = join(payload, "app");
  const net = join(payload, "network");
  mkdirSync(app, { recursive: true });
  for (const dir of ["dist", "dist-server", "certificates"]) copy(join(project, dir), join(app, dir));
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: manifest.name, version, type: "module", private: true }));
  copyFileSync(resolve(process.execPath, "../../LICENSE"), join(app, "NODE-LICENSE"));
  dependencies(work, app);
  for (const dir of ["src", "web", "package.json", "LICENSE", "bin/bjut-network-api.mjs", "bin/bjut-network.mjs"]) {
    copy(join(network, dir), join(net, "runtime", dir));
  }
  buildNetworkWatch(join(net, "network-watch"));
  buildWifiHelper(join(net, "BJUT Wi-Fi.app"));
  for (const file of readdirSync(payload, { recursive: true, withFileTypes: true })) {
    if (file.isSymbolicLink() || /^(?:\.env|credentials\.json|grades\.sqlite.*|state\.json|.*\.log)$/.test(file.name)) {
      throw new Error("发现不应打包的文件 " + file.name);
    }
  }
  run(process.execPath, ["--input-type=module", "-e",
    "import { buildServer } from './dist-server/server/index.js';" +
    "const s = buildServer({databasePath:':memory:',logger:false,serveStatic:true});" +
    "try {for (const url of ['/', '/api/health','/api/settings']) if((await s.inject(url)).statusCode!==200) throw Error(url)} finally {await s.close()}"], app, { HOME: join(work, "home") });
  run("/usr/bin/tar", ["-cf", join(resources, "runtime.tar"), "app", "network"], payload);
}

function installer(work) {
  const volume = join(work, "volume");
  const bundle = join(volume, "安装 BJUT.app");
  const contents = join(bundle, "Contents");
  const resources = join(contents, "Resources");
  for (const dir of ["Helpers", "MacOS", "Resources/scripts"]) mkdirSync(join(contents, dir), { recursive: true });
  const info = {
    CFBundleIdentifier: "cn.local.grade-archive.installer", CFBundleName: "安装 BJUT",
    CFBundleExecutable: "BJUTInstaller", CFBundleIconFile: "BJUT.icns", CFBundlePackageType: "APPL",
    CFBundleVersion: version, CFBundleShortVersionString: version, LSMinimumSystemVersion: "13.5",
    NSHighResolutionCapable: true,
  };
  const plist = join(contents, "Info.plist");
  writeFileSync(plist, JSON.stringify(info));
  run("/usr/bin/plutil", ["-convert", "xml1", plist]);
  copyFileSync(process.execPath, join(contents, "Helpers/node"));
  for (const file of ["install-release.mjs", "macos-launch.mjs", "install-local-domain.mjs", "local-domain-helper.sh"]) {
    copyFileSync(join(project, "scripts", file), join(resources, "scripts", file));
  }
  const icons = join(work, "BJUT.iconset");
  mkdirSync(icons);
  run("/usr/bin/xcrun", ["swift", "scripts/macos/Icon.swift", icons]);
  run("/usr/bin/iconutil", ["-c", "icns", icons, "-o", join(resources, "BJUT.icns")]);
  run("/usr/bin/xcrun", ["swiftc", "-O", "-target", target, "scripts/macos/Installer.swift", "-o", join(contents, "MacOS/BJUTInstaller")]);
  buildPayload(work, resources);
  run("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const dmg = join(work, name + ".dmg");
  run("/usr/bin/hdiutil", ["create", "-quiet", "-volname", "BJUT " + version, "-srcfolder", volume, "-fs", "HFS+", "-format", "UDZO", dmg]);
  run("/usr/bin/hdiutil", ["verify", "-quiet", dmg]);
  mkdirSync(output, { recursive: true });
  const dest = join(output, basename(dmg));
  copyFileSync(dmg, dest);
  writeFileSync(dest + ".sha256", createHash("sha256").update(readFileSync(dmg)).digest("hex") + "  " + basename(dmg) + "\n");
  console.log("已生成", dest);
}

if (process.platform !== "darwin" || Number(process.versions.node.split(".")[0]) < 24) throw new Error("请在 macOS 使用 Node.js 24 或更高版本构建");
const linked = execFileSync("/usr/bin/otool", ["-L", process.execPath], { encoding: "utf8" });
if (linked.trim().split("\n").slice(1).some(line => !/^\s+\/(System|usr\/lib)\//.test(line))) throw new Error("构建需要独立版 Node.js");
const work = mkdtempSync(join(tmpdir(), "bjut-build-"));
try { installer(work); }
finally { rmSync(work, { recursive: true, force: true }); }
