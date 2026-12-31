// Keep release signing on the maintainer's machine. Do not export key material.
import targets from "../../../tools/platforms.json" with { type: "json" };
import { createHash, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json")));
const packages = process.argv.slice(2);
const key = readFileSync(process.env.BJUT_RELEASE_KEY ?? join(homedir(), ".config/bjut-release/signing.pem"));
const publicKey = createPublicKey(readFileSync(join(root, "backend/src/updates/public.pem")));
if (!createPublicKey(key).equals(publicKey)) throw Error("签名密钥与应用内置公钥不匹配");
if (packages.length === 1 && packages[0] === "--check-key") {
  console.log("本机签名密钥与客户端匹配");
} else {
  const names = targets.map(({ suffix }) => "BJUT-" + version + "-" + suffix);
  const folder = dirname(resolve(packages[0] ?? "."));
  const paths = new Map(packages.map(path => [basename(path), resolve(path)]));
  if (packages.length !== names.length || names.some(name => paths.get(name) !== join(folder, name)))
    throw Error("请提供同一目录内当前版本的全部安装包，每个平台限一个");
  const summary = JSON.parse(readFileSync(join(root, "src/domain/release-notes.json"), "utf8"))[version];
  if (!summary?.trim()) throw Error("当前版本缺少更新简介");
  const assets = names.map(name => {
    const data = readFileSync(paths.get(name));
    if (!data.length) throw Error("安装包为空 " + name);
    return { name, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  });
  const bytes = Buffer.from(JSON.stringify({ version, assets, summary }));
  const signature = sign("sha256", bytes, key);
  if (!verify("sha256", bytes, publicKey, signature)) throw Error("签名验证失败");
  for (const { name, sha256 } of assets) writeFileSync(paths.get(name) + ".sha256", sha256 + "  " + name + "\n");
  const path = join(folder, "BJUT-release.json");
  writeFileSync(path, JSON.stringify({ data: bytes.toString("base64"), signature: signature.toString("base64") }) + "\n");
  console.log("已签署", path, version, names);
}
