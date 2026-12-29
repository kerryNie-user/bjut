import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { buildNativeRuntime } from "./native-runtime.mjs";

const project = resolve(import.meta.dirname, "../..");
const privateImage = process.argv.includes("--private");
const output = resolve(project, privateImage ? "../../outputs/private" : "../../outputs/release");
const manifest = JSON.parse(readFileSync(join(project, "package.json")));
const version = manifest.version;
const name = "BJUT-" + version + "-macOS-" + process.arch;
const target = (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macos13.5";
const run = (cmd, args, cwd = project, env = {}) =>
  execFileSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1", MACOSX_DEPLOYMENT_TARGET: "13.5", ...env },
  });
function installer(work) {
  const volume = join(work, "volume");
  const bundle = join(volume, "安装 BJUT.app");
  const contents = join(bundle, "Contents");
  const resources = join(contents, "Resources");
  for (const dir of ["Helpers", "MacOS", "Resources"]) mkdirSync(join(contents, dir), { recursive: true });
  const info = {
    CFBundleIdentifier: "cn.local.grade-archive.installer",
    CFBundleName: "安装 BJUT",
    CFBundleExecutable: "BJUTInstaller",
    CFBundleIconFile: "BJUT.icns",
    CFBundlePackageType: "APPL",
    CFBundleVersion: version,
    CFBundleShortVersionString: version,
    LSMinimumSystemVersion: "13.5",
    NSHighResolutionCapable: true,
  };
  const plist = join(contents, "Info.plist");
  writeFileSync(plist, JSON.stringify(info));
  run("/usr/bin/plutil", ["-convert", "xml1", plist]);
  const icons = join(work, "BJUT.iconset");
  mkdirSync(icons);
  run("/usr/bin/xcrun", ["swift", "scripts/macos/Icon.swift", icons]);
  run("/usr/bin/iconutil", ["-c", "icns", icons, "-o", join(resources, "BJUT.icns")]);
  run("/usr/bin/xcrun", [
    "swiftc",
    "-O",
    "-target",
    target,
    "scripts/macos/Installer.swift",
    "-o",
    join(contents, "MacOS/BJUTInstaller"),
  ]);
  buildNativeRuntime(work, resources, join(contents, "Helpers/bjut-server"));
  copyFileSync(join(project, "dist/LICENSE.txt"), join(volume, "LICENSE.txt"));
  run("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const filename = privateImage ? name + "-private-" + randomBytes(6).toString("hex") : name;
  const dmg = join(work, filename + ".dmg");
  const create = [
    "create",
    "-quiet",
    "-volname",
    "BJUT " + version,
    "-srcfolder",
    volume,
    "-fs",
    "HFS+",
    "-format",
    "UDZO",
  ];
  if (privateImage) {
    const keys = join(homedir(), "Library/Application Support/BJUT Build Keys");
    mkdirSync(keys, { recursive: true, mode: 0o700 });
    const keyFile = join(keys, filename + ".txt");
    const password = randomBytes(24).toString("base64url");
    const input = Buffer.from(password + "\0");
    try {
      execFileSync("/usr/bin/hdiutil", [...create, "-encryption", "AES-256", "-stdinpass", dmg], { input });
      execFileSync("/usr/bin/hdiutil", ["verify", "-quiet", "-stdinpass", dmg], { input });
      writeFileSync(keyFile, password + "\n", { flag: "wx", mode: 0o600 });
      console.log("本机口令文件", keyFile);
    } finally {
      input.fill(0);
    }
  } else {
    run("/usr/bin/hdiutil", [...create, dmg]);
    run("/usr/bin/hdiutil", ["verify", "-quiet", dmg]);
  }
  mkdirSync(output, { recursive: true });
  const dest = join(output, basename(dmg));
  copyFileSync(dmg, dest);
  writeFileSync(
    dest + ".sha256",
    createHash("sha256").update(readFileSync(dmg)).digest("hex") + "  " + basename(dmg) + "\n",
  );
  console.log("已生成", dest);
}

if (process.platform !== "darwin" || Number(process.versions.node.split(".")[0]) < 24)
  throw new Error("请在 macOS 使用 Node.js 24 或更高版本构建");
const work = mkdtempSync(join(tmpdir(), "bjut-build-"));
try {
  installer(work);
} finally {
  rmSync(work, { recursive: true, force: true });
}
