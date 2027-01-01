import { assertPublic } from "../../../tools/check-payload.mjs";
import { execFileSync } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TextDecoder } from "node:util";

const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function textFile(path) {
  if (!lstatSync(path).isFile()) throw new Error("不是普通文件 " + path);
  return decode.decode(readFileSync(path));
}

function notices(root) {
  const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (\S+)/m)[1];
  const metadata = execFileSync("cargo", [
    "metadata", "--locked", "--manifest-path", "backend/Cargo.toml", "--format-version", "1",
    "--filter-platform", host, "--features", "protected-ui",
  ], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const { packages } = JSON.parse(metadata);
  const licenses = {
    octocrab: ["LICENCE-MIT"],
    ring: ["LICENSE", "LICENSE-BoringSSL", "LICENSE-other-bits",
      "src/polyfill/once_cell/LICENSE-APACHE", "src/polyfill/once_cell/LICENSE-MIT"],
    untrusted: ["LICENSE.txt"],
  };
  return Object.entries(licenses).map(([name, paths]) => {
    const pkg = packages.find(p => p.name === name);
    return ["## " + name + " " + pkg.version, ...paths.map(p => textFile(join(dirname(pkg.manifest_path), p)))].join("\n\n");
  }).join("\n\n");
}

// Format: 12-byte IV, encrypted UTF-8 file map, 16-byte GCM tag.
// Only the corresponding native executable receives the key and expected digest.
export function seal(files, version) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("BJUT/UI/1/" + version));
  const pack = Buffer.concat([iv, cipher.update(JSON.stringify(files), "utf8"), cipher.final(), cipher.getAuthTag()]);
  const binding = Buffer.concat([key, createHash("sha256").update(pack).digest()]);
  key.fill(0);
  return { pack, binding };
}

export function collectAssets(input) {
  const dir = join(input, "assets");
  if (!lstatSync(dir).isDirectory()) throw new Error("缺少网页资源目录");
  const files = {};
  for (const name of readdirSync(dir)) {
    const content = textFile(join(dir, name));
    if (!/^[\w.-]+\.(js|css)$/.test(name) || /[#@]\s*sourceMappingURL\s*=/.test(content))
      throw new Error("禁止发布调试或未知资源 " + name);
    assertPublic(name);
    assertPublic(content);
    files["assets/" + name] = content;
  }
  const index = textFile(join(input, "index.html"));
  assertPublic(index);
  const refs = [...index.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map(m => m[1]);
  if (!refs.some(path => path.endsWith(".js")) || refs.some(path => !files[path]))
    throw new Error("网页入口或依赖不完整");
  return { ...files, "index.html": index };
}

export function prepareUI(root, work) {
  const input = join(root, "backend/target/ui-input");
  const dir = join(work, "dist");
  mkdirSync(dir);
  const files = collectAssets(input);
  files["LICENSE.txt"] = textFile(join(root, "../../LICENSE"));
  files["LICENSE.network.txt"] = textFile(join(root, "../../packages/network/LICENSE"));
  files["THIRD-PARTY.txt"] = textFile(join(input, "THIRD-PARTY.txt")) + "\n\n" + notices(root);
  for (const [name, body] of Object.entries(files)) {
    if (!name.startsWith("assets/")) writeFileSync(join(dir, name), body);
  }
  const { version } = JSON.parse(textFile(join(root, "package.json")));
  const { pack, binding } = seal(files, version);
  const path = join(work, "binding.bin");
  try {
    writeFileSync(path, binding, { flag: "wx", mode: 0o600 });
    writeFileSync(join(dir, "ui.bjut"), pack);
  } finally {
    binding.fill(0);
  }
  return path;
}
