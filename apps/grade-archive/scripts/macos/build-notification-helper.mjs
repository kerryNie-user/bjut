import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const identifier = "cn.local.grade-archive.notifications";

export function buildNotificationHelper({ root, work, resources, app }) {
  const bundle = join(app, "BJUT.app");
  const contents = join(bundle, "Contents");
  const output = join(contents, "MacOS", "BJUTNotify");
  const target = (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macos13.5";
  const run = (path, args) => execFileSync(path, args, { cwd: root, stdio: "pipe" });
  for (const name of ["MacOS", "Resources"]) mkdirSync(join(contents, name), { recursive: true });
  writeFileSync(
    join(contents, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: identifier,
      CFBundleExecutable: "BJUTNotify",
      CFBundleName: "BJUT",
      CFBundleDisplayName: "BJUT",
      CFBundlePackageType: "APPL",
      CFBundleVersion: "1",
      CFBundleShortVersionString: "1.0",
      CFBundleIconFile: "BJUT.icns",
      LSUIElement: true,
      LSMinimumSystemVersion: "13.5",
    }),
  );
  run("/usr/bin/plutil", ["-convert", "xml1", join(contents, "Info.plist")]);
  const icon = join(contents, "Resources", "BJUT.icns");
  const existing = join(resources, "BJUT.icns");
  if (existsSync(existing)) copyFileSync(existing, icon);
  else {
    const folder = join(work, "BJUTNotify.iconset");
    mkdirSync(folder, { recursive: true });
    run("/usr/bin/xcrun", ["swift", "scripts/macos/Icon.swift", folder]);
    run("/usr/bin/iconutil", ["-c", "icns", folder, "-o", icon]);
  }
  run("/usr/bin/xcrun", ["swiftc", "-O", "-target", target, "scripts/macos/Notifications.swift", "-o", output]);
  run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, bundle]);
  run("/usr/bin/codesign", ["--verify", "--strict", bundle]);
  return output;
}
