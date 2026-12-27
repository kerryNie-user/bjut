import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { copyFile, link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PendingReason } from "../../../src/domain/learning-materials.js";

export interface DownloadItem { id: string; courseId: string; courseName: string; name: string; version: string; url: string; text?: string; folders?: string[]; }
type Material = Omit<DownloadItem, "url" | "text">;
interface Receipt { path: string; sha256: string; bytes: number; }
type ManualRecord = { state: "marked" } | ({ state: "linked" } & Receipt);
export interface DownloadInspection {
  state: "pending" | "downloaded" | "marked" | "linked";
  localName?: string;
  path?: string;
  pendingReason?: PendingReason;
}

export function safeName(value: string) {
  const cleaned = value.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").slice(0, 120);
  return !cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned) ? `_${cleaned || "file"}` : cleaned;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function hashFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function readRecord<T>(path: string): Promise<T | null> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeRecord(path: string, record: Receipt | ManualRecord) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}.part`;
  try {
    await writeFile(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

// Publish without replacing anything, even if a linked file changed during the download.
async function saveFile(temporary: string, target: string) {
  const { dir, name, ext } = parse(target);
  for (let i = 1; ; i++) {
    const path = i === 1 ? target : join(dir, `${name} (${i})${ext}`);
    try {
      try { await link(temporary, path); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOTSUP" && code !== "EPERM" && code !== "ENOSYS") throw error;
        await copyFile(temporary, path, constants.COPYFILE_EXCL);
      }
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export class DownloadStore {
  private readonly pending = new Set<string>();
  private readonly accountDir: string;
  private readonly rootDir: string;

  constructor(private readonly root: string, account: string, metadataRoot = join(root, ".receipts")) {
    this.accountDir = join(metadataRoot, digest(account).slice(0, 20));
    this.rootDir = join(this.accountDir, digest(resolve(root)));
  }

  private paths(item: Material) {
    const key = digest(JSON.stringify([item.courseId, item.id, item.version])) + ".json";
    return {
      folder: join(this.root, safeName(item.courseName), ...(item.folders ?? []).map(safeName)),
      legacy: join(this.accountDir, key),
      receipt: join(this.rootDir, key),
      manual: join(this.rootDir, "manual", key),
    };
  }

  async inspect(item: Material): Promise<DownloadInspection> {
    const paths = this.paths(item);
    const manual = await readRecord<ManualRecord>(paths.manual);
    if (manual?.state === "marked") return { state: "marked" };
    const linked = manual?.state === "linked";
    const receipt = linked ? manual : await readRecord<Receipt>(paths.receipt) ?? await readRecord<Receipt>(paths.legacy);
    if (!receipt || typeof receipt.path !== "string" || !isAbsolute(receipt.path)
      || (!linked && dirname(receipt.path) !== paths.folder)) return { state: "pending" };
    try {
      const info = await stat(receipt.path);
      if (!info.isFile()) return { state: "pending", pendingReason: "missing" };
      if (info.size === receipt.bytes && await hashFile(receipt.path) === receipt.sha256) {
        return { state: linked ? "linked" : "downloaded", path: receipt.path, localName: basename(receipt.path) };
      }
      return { state: "pending", pendingReason: "modified" };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { state: "pending", pendingReason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable" };
    }
  }

  async isDownloaded(item: Material) {
    return (await this.inspect(item)).state !== "pending";
  }

  async mark(item: Material) {
    await writeRecord(this.paths(item).manual, { state: "marked" });
  }

  async link(item: Material, absolutePath: string) {
    if (!isAbsolute(absolutePath)) throw new Error("请选择本机文件");
    let record: ManualRecord;
    try {
      const file = await stat(absolutePath);
      if (!file.isFile() || file.size === 0) throw new Error();
      record = { state: "linked", path: absolutePath, bytes: file.size, sha256: await hashFile(absolutePath) };
    } catch { throw new Error("请选择可读取且非空的文件"); }
    await writeRecord(this.paths(item).manual, record);
  }

  async reset(item: Material) {
    await rm(this.paths(item).manual, { force: true });
  }

  async download(item: DownloadItem, request: (url: string) => Promise<Response>, signal?: AbortSignal) {
    const { folder, receipt } = this.paths(item);
    if (this.pending.has(receipt)) throw new Error("该文件正在下载");
    this.pending.add(receipt);
    let temporary: string | undefined;
    try {
      signal?.throwIfAborted();
      const existing = await this.inspect(item);
      if (existing.state !== "pending") return { status: "skipped" as const, path: existing.path };
      await mkdir(folder, { recursive: true });
      signal?.throwIfAborted();
      const response = item.text === undefined ? await request(item.url) : new Response(item.text);
      if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`);
      const type = response.headers.get("content-type") ?? "";
      if (/text\/html|application\/json/i.test(type) && !/\.(html?|json)$/i.test(item.name)) {
        await response.body.cancel();
        throw new Error("下载返回了登录页或错误信息，未保存为课件");
      }
      let bytes = 0;
      const hash = createHash("sha256");
      const meter = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; hash.update(chunk); callback(null, chunk); } });
      temporary = join(folder, `.${randomUUID()}.part`);
      await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal });
      const expected = response.headers.get("content-length");
      if (bytes === 0 || (expected && !response.headers.get("content-encoding") && bytes !== Number(expected))) throw new Error("文件不完整，请重新下载");
      const path = await saveFile(temporary, join(folder, safeName(item.name)));
      await writeRecord(receipt, { path, bytes, sha256: hash.digest("hex") });
      await this.reset(item);
      return { status: "downloaded" as const, path };
    } finally {
      this.pending.delete(receipt);
      if (temporary) await rm(temporary, { force: true });
    }
  }
}
