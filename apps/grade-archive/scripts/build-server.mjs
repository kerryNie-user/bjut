import { checkFile } from "../../../tools/check-payload.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareUI } from "./protect-ui.mjs";
import { buildNotificationHelper } from "./macos/build-notification-helper.mjs";

export const project = resolve(import.meta.dirname, "..");
export function serverBinary(root = project, platform = process.platform) {
  return join(root, "backend", "target", "release", platform === "win32" ? "bjut-server.exe" : "bjut-server");
}
export function cleanServerOutput(root) {
  rmSync(join(root, "dist-server"), { recursive: true, force: true });
}

export function buildServer(root = project) {
  if (process.platform === "darwin" && process.arch !== "arm64")
    throw new Error("请在 Apple 芯片 Mac 上使用 ARM64 版 Node.js 构建");
  const env = { ...process.env };
  // Rust retains source paths in panic locations even when debug symbols are stripped.
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
  env.CARGO_ENCODED_RUSTFLAGS = [
    ...flags.filter(Boolean),
    "--remap-path-prefix=" + homedir() + "=/builder",
    "--remap-path-prefix=" + (env.CARGO_HOME || join(homedir(), ".cargo")) + "=/cargo",
    "--remap-path-prefix=" + resolve(root, "../..") + "=/workspace",
    "--remap-path-prefix=" + root + "=/src",
  ].join("\x1f");
  delete env.RUSTFLAGS;
  if (process.platform === "darwin") env.MACOSX_DEPLOYMENT_TARGET = "13.5";
  const work = mkdtempSync(join(root, "backend/target/ui-build-"));
  const dist = join(root, "dist");
  const output = join(work, "dist");
  const old = join(work, "previous");
  try {
    env.BJUT_UI_BINDING_FILE = prepareUI(root, work);
    rmSync(join(root, "backend/target/ui-input"), { recursive: true, force: true });
    execFileSync("cargo", [
      "build", "--locked", "--release", "--features", "protected-ui",
      "--manifest-path", "backend/Cargo.toml", "--target-dir", "backend/target",
    ], { cwd: root, env, stdio: "inherit" });
    checkFile(serverBinary(root));
    execFileSync(serverBinary(root), ["--verify-ui", output], { stdio: "inherit" });
    // The local server also looks for the signed notification app beside its binary.
    if (process.platform === "darwin") {
      buildNotificationHelper({ root, work, resources: work, app: dirname(serverBinary(root)) });
    }
    if (existsSync(dist)) renameSync(dist, old);
    try {
      renameSync(output, dist);
    } catch (error) {
      if (existsSync(old)) renameSync(old, dist);
      throw error;
    }
    cleanServerOutput(root);
    return serverBinary(root);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) buildServer();
