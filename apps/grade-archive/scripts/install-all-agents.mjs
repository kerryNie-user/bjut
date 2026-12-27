import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function installAllAgents({ run = execFileSync, nodePath = process.execPath } = {}) {
  const installGrade = fileURLToPath(new URL("./install-launch-agent.mjs", import.meta.url));
  run(nodePath, [installGrade], { stdio: "inherit" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) installAllAgents();
