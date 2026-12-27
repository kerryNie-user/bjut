import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { buildNativeRuntime } from "./native-runtime.mjs";

const project = resolve(import.meta.dirname, "../..");
const output = resolve(project, "../../outputs/release");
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
  run("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const dmg = join(work, name + ".dmg");
  run("/usr/bin/hdiutil", [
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
    dmg,
  ]);
  run("/usr/bin/hdiutil", ["verify", "-quiet", dmg]);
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
