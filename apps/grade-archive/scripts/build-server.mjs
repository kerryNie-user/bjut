import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function cleanServerOutput(projectRoot) {
  rmSync(join(projectRoot, "dist-server"), { recursive: true, force: true });
}

export function buildServer(projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
  cleanServerOutput(projectRoot);
  execFileSync(process.execPath, [
    join(projectRoot, "node_modules", "typescript", "bin", "tsc"),
    "-p",
    join(projectRoot, "tsconfig.server.build.json"),
  ], { cwd: projectRoot, stdio: "inherit" });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) buildServer();
