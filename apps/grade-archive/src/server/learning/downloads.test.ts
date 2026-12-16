import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DownloadStore, safeName } from "./downloads.js";

const item = {
  id: "1", courseId: "2", courseName: "课程", folders: ["第一讲"], name: "课件.pdf",
  version: "v1", url: "https://example.test/file",
};
const fetch = vi.fn(async () => new Response("document"));
let dir: string;
let root: string;
let metadata: string;
let store: DownloadStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bjut-download-"));
  root = join(dir, "downloads");
  metadata = join(dir, "receipts");
  store = new DownloadStore(root, "account-a", metadata);
  fetch.mockClear();
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("skips verified files, redownloads damaged files and separates accounts", async () => {
  const first = await store.download(item, fetch);
  expect(first.status).toBe("downloaded");
  expect(await store.inspect(item)).toEqual({ state: "downloaded", path: first.path, localName: item.name });
  expect((await store.download(item, fetch)).status).toBe("skipped");
  await writeFile(first.path!, "corrupted");
  const second = await store.download(item, fetch);
  expect(second.status).toBe("downloaded");
  expect((await new DownloadStore(root, "account-b", metadata).download(item, fetch)).path).not.toBe(second.path);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("rejects login HTML instead of recording it as a downloaded document", async () => {
  await expect(store.download(item, async () => new Response("login", { headers: { "content-type": "text/html" } }))).rejects.toThrow("登录页");
  expect(safeName("CON.txt")).toBe("_CON.txt");
  expect(safeName("../../test")).not.toContain("/");
});

it("keeps old receipts when setting and removing a manual mark", async () => {
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const folder = join(root, item.courseName, ...item.folders);
  const path = join(folder, item.name);
  const oldReceipts = join(metadata, digest("account-a").slice(0, 20));
  const key = digest(JSON.stringify([item.courseId, item.id, item.version]));
  await mkdir(folder, { recursive: true });
  await mkdir(oldReceipts, { recursive: true });
  await writeFile(path, "old");
  await writeFile(join(oldReceipts, key + ".json"), JSON.stringify({ path, sha256: digest("old"), bytes: 3 }));
  expect(await store.inspect(item)).toMatchObject({ state: "downloaded", path });
  await store.mark(item);
  await store.reset(item);
  expect(await store.inspect(item)).toMatchObject({ state: "downloaded", path });
  expect(await new DownloadStore(join(dir, "other"), "account-a", metadata).isDownloaded(item)).toBe(false);
});

it("retains independent receipts when switching between roots", async () => {
  const other = new DownloadStore(join(dir, "other"), "account-a", metadata);
  const first = await store.download(item, fetch);
  const second = await other.download(item, fetch);
  expect(second.path).not.toBe(first.path);
  expect(await store.inspect(item)).toMatchObject({ state: "downloaded", path: first.path });
  expect(await other.inspect(item)).toMatchObject({ state: "downloaded", path: second.path });
});

it("persists marks scoped to account, root, course and version until reset", async () => {
  await store.mark(item);
  const restored = new DownloadStore(root, "account-a", metadata);
  expect(await restored.inspect(item)).toEqual({ state: "marked" });
  expect(await restored.isDownloaded(item)).toBe(true);
  expect((await restored.download(item, fetch)).status).toBe("skipped");
  expect(fetch).not.toHaveBeenCalled();
  expect(await restored.isDownloaded({ ...item, courseId: "3" })).toBe(false);
  expect(await restored.isDownloaded({ ...item, version: "v2" })).toBe(false);
  expect(await new DownloadStore(root, "account-b", metadata).isDownloaded(item)).toBe(false);
  expect(await new DownloadStore(join(dir, "other"), "account-a", metadata).isDownloaded(item)).toBe(false);
  await restored.reset(item);
  expect(await store.inspect(item)).toEqual({ state: "pending" });
  expect((await store.download(item, fetch)).status).toBe("downloaded");
});

it("links an existing file without copying, downloading or removing it on reset", async () => {
  const path = join(dir, "我自存的文件.pdf");
  await writeFile(path, "existing");
  await store.link(item, path);
  const restored = new DownloadStore(root, "account-a", metadata);
  expect(await restored.inspect(item)).toEqual({ state: "linked", path, localName: "我自存的文件.pdf" });
  expect(await restored.download(item, fetch)).toEqual({ status: "skipped", path });
  expect(fetch).not.toHaveBeenCalled();
  await restored.reset(item);
  expect(await store.inspect(item)).toEqual({ state: "pending" });
  expect(await readFile(path, "utf8")).toBe("existing");
  await store.link(item, path);
  await rm(path);
  expect(await store.inspect(item)).toEqual({ state: "pending", pendingReason: "missing" });
});

it("detects same-size edits and never overwrites a linked file with the same destination name", async () => {
  const folder = join(root, item.courseName, ...item.folders);
  const path = join(folder, item.name);
  await mkdir(folder, { recursive: true });
  await writeFile(path, "original");
  await store.link(item, path);
  await writeFile(path, "modified");
  expect(await store.inspect(item)).toEqual({ state: "pending", pendingReason: "modified" });
  expect(await store.isDownloaded(item)).toBe(false);
  const downloaded = await store.download(item, fetch);
  expect(downloaded).toEqual({ status: "downloaded", path: join(folder, "课件 (2).pdf") });
  expect(await readFile(path, "utf8")).toBe("modified");
  expect(await store.inspect(item)).toMatchObject({ state: "downloaded", path: downloaded.path });
});

it("rejects invalid associations without losing an earlier mark", async () => {
  const empty = join(dir, "empty");
  await writeFile(empty, "");
  await store.mark(item);
  for (const path of [dir, "relative.txt", empty, join(dir, "missing")]) {
    await expect(store.link(item, path)).rejects.toThrow("请选择");
  }
  expect(await store.inspect(item)).toEqual({ state: "marked" });
});
