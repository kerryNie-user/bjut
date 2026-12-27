import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { project } from "../build-server.mjs";
import { buildNativeRuntime } from "./native-runtime.mjs";

// Source installs and the signed disk image share one transactional installer.
export function installLaunchAgent(root = project) {
  if (process.platform !== "darwin") throw new Error("launchd 安装仅支持 macOS");
  const work = mkdtempSync(join(tmpdir(), "bjut-install-"));
  try {
    const executable = join(work, "bjut-server");
    const resources = join(work, "Resources");
    buildNativeRuntime(work, resources, executable, root);
    execFileSync(executable, ["--install-no-open", resources], { stdio: "inherit" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
