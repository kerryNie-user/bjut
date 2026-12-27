import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const project = resolve(import.meta.dirname, "..");
export function serverBinary(root = project, platform = process.platform) {
  return join(root, "backend", "target", "release", platform === "win32" ? "bjut-server.exe" : "bjut-server");
}
export function cleanServerOutput(root) {
  rmSync(join(root, "dist-server"), { recursive: true, force: true });
}

export function buildServer(root = project) {
  const env = { ...process.env };
  if (process.platform === "darwin") env.MACOSX_DEPLOYMENT_TARGET = "13.5";
  execFileSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--manifest-path",
      "backend/Cargo.toml",
      "--target-dir",
      "backend/target",
    ],
    { cwd: root, env, stdio: "inherit" },
  );
  cleanServerOutput(root);
  return serverBinary(root);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) buildServer();
