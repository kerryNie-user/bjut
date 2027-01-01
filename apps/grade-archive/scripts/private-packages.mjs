// Run on the release Mac after signing. The public updater continues to use the original installers.
import targets from "../../../tools/platforms.json" with { type: "json" };
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const app = resolve(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(app, "package.json")));
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function installers(dir) {
  const signed = JSON.parse(readFileSync(join(dir, "BJUT-release.json")));
  const bytes = Buffer.from(signed.data, "base64");
  const publicKey = readFileSync(join(app, "backend/src/updates/public.pem"));
  if (!verify("sha256", bytes, publicKey, Buffer.from(signed.signature, "base64")))
    throw new Error("安装包清单签名无效");
  const release = JSON.parse(bytes);
  const expected = targets.map(entry => entry.suffix);
  if (release.version !== version || release.assets.length !== expected.length)
    throw new Error(`需要当前版本的 ${expected.length} 个安装包`);
  return expected.map(suffix => {
    const name = "BJUT-" + version + "-" + suffix;
    const asset = release.assets.find(item => item.name === name);
    if (!asset || sha(join(dir, name)) !== asset.sha256) throw new Error("安装包校验失败 " + name);
    return asset;
  });
}

export function encryptInstaller(dir, asset, output, secret) {
  const program = spawnSync("7zz", ["i"], { stdio: "ignore" }).status === 0 ? "7zz" : "7z";
  const file = join(output, asset.name + ".7z");
  // Bare -p prompts twice when creating. Never put passwords in argv, logs, or environment variables.
  const run = (args, input) => {
    const result = spawnSync(program, args, { input, cwd: dir, timeout: 60000, stdio: ["pipe", "ignore", "ignore"] });
    if (result.error || result.signal) throw new Error("无法运行 7-Zip，请检查发布机环境");
    return result.status;
  };
  const scratch = mkdtempSync(join(tmpdir(), "bjut-archive-check-"));
  try {
    if (run(["a", "-t7z", "-mx=0", "-mhe=on", "-p", file, asset.name], secret + "\n" + secret + "\n") !== 0 ||
        run(["l", file], "invalid\n") === 0 ||
        run(["x", "-o" + scratch, file], secret + "\n") !== 0 ||
        sha(join(scratch, asset.name)) !== asset.sha256)
      throw new Error("加密或解压校验失败 " + asset.name);
    writeFileSync(file + ".sha256", sha(file) + "  " + basename(file) + "\n", { flag: "wx" });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pack() {
  if (process.platform !== "darwin") throw new Error("请在安装了 7-Zip 的 Mac 发布机上执行");
  const dir = resolve(app, "../../outputs/release");
  const files = installers(dir);
  const parent = resolve(app, "../../outputs/private");
  const keys = join(homedir(), "Library/Application Support/BJUT Build Keys");
  for (const path of [keys, parent]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const output = mkdtempSync(join(parent, "BJUT-" + version + "-"));
  const keyFile = join(keys, basename(output) + ".txt");
  try {
    const entries = files.map(asset => {
      const secret = randomBytes(24).toString("base64url");
      encryptInstaller(dir, asset, output, secret);
      return asset.name + ".7z\t" + secret;
    });
    writeFileSync(keyFile, entries.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
  console.log("加密安装包", output);
  console.log("独立口令文件", keyFile);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) pack();
