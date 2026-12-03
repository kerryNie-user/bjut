import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function installAllAgents({ platform = process.platform, run = execFileSync, nodePath = process.execPath } = {}) {
  const installGrade = fileURLToPath(new URL("./install-launch-agent.mjs", import.meta.url));
  run(nodePath, [installGrade], { stdio: "inherit" });
  // macOS installs the native watcher with the grade service. Only Windows keeps
  // the separate network background launcher until it has an OS-event watcher.
  if (platform === "win32") {
    const networkEntry = fileURLToPath(new URL("../../../packages/network/bin/bjut-network.mjs", import.meta.url));
    run(nodePath, [networkEntry, "install-agent"], { stdio: "inherit" });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) installAllAgents();
