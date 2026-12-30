// 在发布机上离线签署安装包清单。私钥不进源码、构建机或安装包。
import { createHash, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json")));
const packages = process.argv.slice(2);
const platforms = ["macOS-arm64.dmg", "macOS-x64.dmg", "Windows-x64.exe", "Ubuntu-amd64.deb", "Ubuntu-arm64.deb"];
const assets = packages.map(path => {
  const name = basename(path);
  if (!platforms.some(target => name === "BJUT-" + version + "-" + target)) throw Error("安装包名称或版本不符 " + name);
  const data = readFileSync(path);
  const sha256 = createHash("sha256").update(data).digest("hex");
  writeFileSync(path + ".sha256", sha256 + "  " + name + "\n");
  return { name, size: data.length, sha256 };
});
if (!assets.length || new Set(assets.map(item => item.name)).size !== assets.length) throw Error("请传入各平台的安装包，每个平台限一个");
const summary = JSON.parse(readFileSync(join(root, "src/domain/release-notes.json"), "utf8"))[version];
if (!summary?.trim()) throw Error("当前版本缺少更新简介");
const bytes = Buffer.from(JSON.stringify({ version, assets, summary }));
const key = readFileSync(process.env.BJUT_RELEASE_KEY ?? join(homedir(), ".config/bjut-release/signing.pem"));
const signature = sign("sha256", bytes, key);
const publicKey = readFileSync(join(root, "backend/src/updates/public.pem"));
if (!verify("sha256", bytes, publicKey, signature)) throw Error("签名与应用内置公钥不匹配");
const path = join(dirname(packages[0]), "BJUT-release.json");
writeFileSync(path, JSON.stringify({ data: bytes.toString("base64"), signature: signature.toString("base64") }) + "\n");
console.log("已签署", path, version, assets.map(asset => asset.name));
