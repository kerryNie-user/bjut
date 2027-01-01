import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { startServer } from "../scripts/start-server.mjs";
import { project } from "../scripts/build-server.mjs";

export function isolate(root) {
  return { HOME: root, USERPROFILE: root, LOCALAPPDATA: root, XDG_DATA_HOME: root };
}
export async function site({ root, db, port, binary } = {}) {
  const home = root ?? mkdtempSync(join(tmpdir(), "bjut-site-"));
  if (!port) {
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    port = listener.address().port;
    listener.close();
    await once(listener, "close");
  }
  const url = "http://127.0.0.1:" + port;
  const environment = {
    ...process.env,
    ...isolate(home),
    GRADE_ARCHIVE_PORT: String(port),
    GRADE_ARCHIVE_DATABASE: db ?? join(home, "test.sqlite"),
    GRADE_ARCHIVE_DISABLE_BACKGROUND: "1",
  };
  // A prior binary can exercise database reopening without serving or
  // attempting to pair itself with the current release's frontend assets.
  const child = binary ? spawn(binary, [], {
    cwd: home, env: { ...environment, GRADE_ARCHIVE_SERVE_STATIC: "0" },
    stdio: ["ignore", "inherit", "inherit"], windowsHide: true,
  }) : startServer(project, environment);
  const stopped = once(child, "exit");
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const limit = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      await stopped;
    } finally {
      clearTimeout(limit);
      if (!root) rmSync(home, { recursive: true, force: true });
    }
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) break;
    const up = await fetch(url + "/api/health")
      .then((v) => v.json())
      .catch(() => null);
    if (up?.status === "ok") return { url, close };
    await delay(50);
  }
  await close();
  throw new Error("Rust 测试服务未启动");
}

// Playwright uses the same isolated server as the API comparisons.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await site({ port: Number(process.env.GRADE_ARCHIVE_PORT), db: ":memory:" });
  let stopping;
  const close = () => {
    stopping ??= server.close();
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
