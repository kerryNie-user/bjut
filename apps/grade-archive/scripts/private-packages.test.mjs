import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encryptInstaller } from "./private-packages.mjs";

const available = ["7zz", "7z"].some(bin => spawnSync(bin, ["i"], { stdio: "ignore" }).status === 0);
test("加密安装包需要口令，解压后与原件一致", { skip: !available }, () => {
  const dir = mkdtempSync(join(tmpdir(), "bjut-private-test-"));
  try {
    const name = "installer test.deb";
    const body = randomBytes(256);
    const secret = randomBytes(24).toString("base64url");
    const sha256 = createHash("sha256").update(body).digest("hex");
    writeFileSync(join(dir, name), body);
    encryptInstaller(dir, { name, sha256 }, dir, secret);
    const archive = readFileSync(join(dir, name + ".7z"));
    for (const bytes of [name, body, secret]) assert.equal(archive.includes(bytes), false);
    const digest = createHash("sha256").update(archive).digest("hex");
    assert.equal(readFileSync(join(dir, name + ".7z.sha256"), "utf8"), digest + "  " + name + ".7z\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
