import assert from "node:assert/strict";
import { createDecipheriv, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertPublic } from "../../../tools/check-payload.mjs";
import { collectAssets, seal } from "./protect-ui.mjs";

function open({ pack, binding }, version) {
  const cipher = createDecipheriv("aes-256-gcm", binding.subarray(0, 32), pack.subarray(0, 12));
  cipher.setAAD(Buffer.from("BJUT/UI/1/" + version));
  cipher.setAuthTag(pack.subarray(-16));
  return JSON.parse(Buffer.concat([cipher.update(pack.subarray(12, -16)), cipher.final()]).toString());
}

test("网页资源按构建独立加密，版本、密钥和内容均须匹配", () => {
  const files = { "assets/main.js": 'alert("仅作本地测试")' };
  const a = seal(files, "1");
  const b = seal(files, "1");
  assert.deepEqual(open(a, "1"), files);
  assert.equal(a.pack.includes(files["assets/main.js"]), false);
  assert.notDeepEqual(a.pack, b.pack);
  assert.notDeepEqual(a.binding.subarray(0, 32), b.binding.subarray(0, 32));
  assert.deepEqual(a.binding.subarray(32), createHash("sha256").update(a.pack).digest());
  assert.throws(() => open(a, "2"));
  assert.throws(() => open({ ...a, binding: b.binding }, "1"));
  for (const index of [0, 12, a.pack.length - 1]) {
    const pack = Buffer.from(a.pack);
    pack[index] ^= 1;
    assert.throws(() => open({ ...a, pack }, "1"));
  }
});

test("缺失脚本、源映射或未知文件均会阻止打包", t => {
  const root = mkdtempSync(join(tmpdir(), "bjut-ui-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), '<script src="/assets/main.js"></script>');
  const asset = join(root, "assets/main.js");
  assert.throws(() => collectAssets(root), /依赖不完整/);
  writeFileSync(asset, "//# sourceMappingURL=data:application/json;base64,e30=");
  assert.throws(() => collectAssets(root), /禁止发布/);
  writeFileSync(asset, "export default 42");
  assert.equal(collectAssets(root)["assets/main.js"], "export default 42");
  for (const name of ["main.js.map", "private.key", "data.db"]) {
    const extra = join(root, "assets", name);
    writeFileSync(extra, "{}");
    assert.throws(() => collectAssets(root), /禁止发布/);
    rmSync(extra);
  }
});

test("封装前按公开接口清单检查网页和原生程序", () => {
  assert.doesNotThrow(() => assertPublic("/api/enrollment/search"));
  const adjacent = ["/api/enrollment", "/api/enrollment/search", "/api/enrollment/more", "next"].join("");
  assert.doesNotThrow(() => assertPublic(Buffer.from(adjacent)));
  assert.throws(() => assertPublic(Buffer.from(adjacent + "/api/enrollment/" + "unexpected")));
  const marker = ["Enrollment", "Worker"].join("");
  for (const item of ["/api/enrollment/" + "unexpected", "/xsxk/" + "new.html", marker, marker.toLowerCase()]) {
    assert.throws(() => assertPublic(item), /停止打包/);
    assert.throws(() => assertPublic(Buffer.from(item)), /停止打包/);
  }
  assert.throws(() => assertPublic(Buffer.from(marker, "utf16le")), /停止打包/);
});
