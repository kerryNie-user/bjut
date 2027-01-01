// Run after pnpm build. Only a private copy is modified during rejection tests.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { project, serverBinary } from "../scripts/build-server.mjs";
import { assertPublic, checkFile } from "../../../tools/check-payload.mjs";
import { site } from "./native-site.mjs";

checkFile(serverBinary());
// Inspect the actual release executable so a build-profile change cannot silently ship debug data.
if (process.platform === "darwin") {
  const symbols = execFileSync("nm", ["-jU", serverBinary()], { encoding: "utf8" });
  assert.doesNotMatch(symbols, /bjut_server|protected_ui|__ZN\d|__R[NIC]/);
  const headers = execFileSync("otool", ["-l", serverBinary()], { encoding: "utf8" });
  assert.doesNotMatch(headers, /__DWARF|__debug_info/);
} else if (process.platform === "linux") {
  const sections = execFileSync("readelf", ["-SW", serverBinary()], { encoding: "utf8" });
  assert.doesNotMatch(sections, /\.(?:symtab|debug_info|zdebug_info)\s/);
}

const copy = mkdtempSync(join(tmpdir(), "bjut-package-test-"));
function verify() {
  const result = spawnSync(serverBinary(), ["--verify-ui", copy], { timeout: 15000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result.status;
}
try {
  cpSync(join(project, "dist"), copy, { recursive: true });
  assert.equal(verify(), 0);
  const files = ["ui.bjut", "index.html", "LICENSE.txt", "LICENSE.network.txt", "THIRD-PARTY.txt"];
  assert.deepEqual(readdirSync(copy).sort(), files.sort());
  const notices = readFileSync(join(copy, "THIRD-PARTY.txt"), "utf8");
  for (const name of ["octocrab", "ring", "untrusted"])
    assert.match(notices, new RegExp("^## " + name + " [0-9]+\\.", "m"));
  for (const name of files) {
    const file = join(copy, name);
    const bytes = readFileSync(file);
    rmSync(file);
    assert.notEqual(verify(), 0, name);
    const altered = Buffer.from(bytes);
    altered[altered.length - 1] ^= 1;
    writeFileSync(file, altered);
    assert.notEqual(verify(), 0, name);
    writeFileSync(file, bytes);
  }
  writeFileSync(join(copy, "debug.js.map"), "{}");
  assert.notEqual(verify(), 0);
} finally {
  rmSync(copy, { recursive: true, force: true });
}

const app = await site({ db: ":memory:" });
try {
  for (const [route, file] of [
    ["/timetable", "dist/index.html"], ["/LICENSE.txt", "../../LICENSE"],
    ["/LICENSE.network.txt", "../../packages/network/LICENSE"], ["/THIRD-PARTY.txt", "dist/THIRD-PARTY.txt"],
  ]) {
    const response = await fetch(app.url + route);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(project, file)));
  }
  for (const path of ["/ui.bjut", "/binding.bin", "/assets/absent.js", "/assets/debug.js.map"]) {
    assert.equal((await fetch(app.url + path)).status, 404, path);
  }
  const html = await (await fetch(app.url)).text();
  assertPublic(html);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(m => m[1]);
  assert.ok(assets.length >= 2);
  for (const path of assets) {
    const response = await fetch(app.url + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), path.endsWith(".css") ? /text\/css/ : /javascript/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const text = await response.text();
    assert.ok(text.length > 0);
    assertPublic(text);
  }
  console.log("发布资源、篡改拒绝、许可文本及隔离服务校验通过");
} finally {
  await app.close();
}
