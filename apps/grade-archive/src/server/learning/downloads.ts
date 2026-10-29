import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, dirname, parse } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface DownloadItem { id: string; courseId: string; courseName: string; name: string; version: string; url: string; folders?: string[]; }
interface Receipt { path: string; sha256: string; bytes: number; }
export function safeName(value: string) {
  const cleaned = value.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").slice(0, 120);
  return !cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned) ? `_${cleaned || "file"}` : cleaned;
}
async function hashFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
export class DownloadStore {
  private pending = new Set<string>();
  constructor(private root: string, private account: string, private metadataRoot = join(root, ".receipts")) {}
  async isDownloaded(item: DownloadItem) {
    const accountKey=createHash('sha256').update(this.account).digest('hex').slice(0,20);
    const key=createHash('sha256').update(JSON.stringify([item.courseId,item.id,item.version])).digest('hex');
    try {
      const receipt=JSON.parse(await readFile(join(this.metadataRoot,accountKey,`${key}.json`),'utf8')) as Receipt;
      if(dirname(receipt.path)!==join(this.root,safeName(item.courseName),...(item.folders??[]).map(safeName)))return false;
      return (await stat(receipt.path)).size===receipt.bytes && await hashFile(receipt.path)===receipt.sha256;
    } catch {return false;}
  }
  async download(item: DownloadItem, request: (url: string) => Promise<Response>, signal?: AbortSignal) {
    const accountKey = createHash("sha256").update(this.account).digest("hex").slice(0, 20);
    const key = createHash("sha256").update(JSON.stringify([item.courseId, item.id, item.version])).digest("hex");
    if (this.pending.has(key)) throw new Error("该文件正在下载");
    this.pending.add(key);
    const folder = join(this.root, safeName(item.courseName), ...(item.folders ?? []).map(safeName));
    const receipts = join(this.metadataRoot, accountKey);
    const receiptPath = join(receipts, `${key}.json`);
    let destination = join(folder, safeName(item.name));
    let owned = false;
    try { const receipt = JSON.parse(await readFile(receiptPath, "utf8")) as Receipt; if (dirname(receipt.path) === folder) { destination = receipt.path; owned = true; } } catch {}
    if (!owned) { const original = parse(destination); let suffix = 2; while (await stat(destination).then(() => true, () => false)) destination = join(folder, `${original.name} (${suffix++})${original.ext}`); }
    const temporary = `${destination}.${randomUUID()}.part`;
    try {
      await mkdir(folder, { recursive: true });
      await mkdir(receipts, { recursive: true });
      try {
        const receipt = JSON.parse(await readFile(receiptPath, "utf8")) as Receipt;
        const info = await stat(destination);
        if (receipt.path === destination && receipt.bytes === info.size && receipt.sha256 === await hashFile(destination)) return { status: "skipped" as const, path: destination };
      } catch { /* Missing or damaged files must be downloaded again. */ }
      signal?.throwIfAborted();
      const response = await request(item.url);
      if (!response.ok || !response.body) throw new Error(`下载失败（HTTP ${response.status}）`);
      const type = response.headers.get("content-type") ?? "";
      if (/text\/html|application\/json/i.test(type) && !/\.(html?|json)$/i.test(item.name)) {
        await response.body.cancel();
        throw new Error("下载返回了登录页或错误信息，未保存为课件");
      }
      let bytes = 0;
      const hash = createHash("sha256");
      const meter = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; hash.update(chunk); callback(null, chunk); } });
      await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal });
      const expected = response.headers.get("content-length");
      if (bytes === 0 || (expected && !response.headers.get("content-encoding") && bytes !== Number(expected))) throw new Error("文件不完整，请重新下载");
      await rename(temporary, destination);
      const receipt: Receipt = { path: destination, bytes, sha256: hash.digest("hex") };
      const receiptTemp = `${receiptPath}.${randomUUID()}.part`;
      await writeFile(receiptTemp, JSON.stringify(receipt), { mode: 0o600 });
      await rename(receiptTemp, receiptPath);
      return { status: "downloaded" as const, path: destination };
    } finally { this.pending.delete(key); await rm(temporary, { force: true }); }
  }
}
