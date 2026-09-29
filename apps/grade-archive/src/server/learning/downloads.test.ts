import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DownloadStore, safeName } from "./downloads.js";
it("skips verified files, redownloads damaged files and separates accounts", async () => {
 const root = await mkdtemp(join(tmpdir(), "bjut-download-"));
 try {
  const item = { id:"1", courseId:"2", courseName:"course", name:"../notes.pdf", version:"v1", url:"https://example.test/file" };
  const fetch = vi.fn(async () => new Response("document"));
  const store = new DownloadStore(root,"account-a");
  const first = await store.download(item,fetch);
  expect(first.status).toBe("downloaded");
  expect((await store.download(item,fetch)).status).toBe("skipped");
  await writeFile(first.path,"corrupted");
  expect((await store.download(item,fetch)).status).toBe("downloaded");
  expect((await new DownloadStore(root,"account-b").download(item,fetch)).path).not.toBe(first.path);
  expect(fetch).toHaveBeenCalledTimes(3);
 } finally { await rm(root,{recursive:true,force:true}); }
});
it("rejects login HTML instead of recording it as a downloaded document", async () => {
 const root=await mkdtemp(join(tmpdir(),"bjut-download-"));
 try { await expect(new DownloadStore(root,"a").download({id:"1",courseId:"2",courseName:"c",name:"a.pdf",version:"1",url:"https://example.test"},async()=>new Response("login",{headers:{"content-type":"text/html"}}))).rejects.toThrow("登录页"); }
 finally { await rm(root,{recursive:true,force:true}); }
 expect(safeName("CON.txt")).toBe("_CON.txt");
 expect(safeName("../../test")).not.toContain("/");
});
