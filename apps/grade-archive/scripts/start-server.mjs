import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function createServerEnvironment(environment = process.env) {
  return { ...environment, GRADE_ARCHIVE_SERVE_STATIC: "1" };
}

export function startServer(projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
  return spawn(process.execPath, [join(projectRoot, "dist-server", "server", "index.js")], {
    cwd: projectRoot,
    env: createServerEnvironment(),
    stdio: "inherit",
  });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const child = startServer();
  child.once("error", (error) => {
    console.error(error);
    process.exitCode = 1;
  });
  child.once("exit", (code) => { process.exitCode = code ?? 1; });
}
