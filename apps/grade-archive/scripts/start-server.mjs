import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { project, serverBinary } from "./build-server.mjs";

export function createServerEnvironment(environment = process.env) {
  return { ...environment, GRADE_ARCHIVE_SERVE_STATIC: "1" };
}
export function startServer(root = project, environment = process.env) {
  return spawn(serverBinary(root), [], {
    cwd: root,
    env: createServerEnvironment(environment),
    stdio: "inherit",
    windowsHide: true,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const child = startServer();
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.once("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
