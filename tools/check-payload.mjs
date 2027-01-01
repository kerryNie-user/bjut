// Check the actual browser assets before sealing and the native executables
// before staging them. The release audit uses the same published interface list.
import { lstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const rules = JSON.parse(readFileSync(new URL("./public-surface.json", import.meta.url), "utf8"));
const excluded = rules.excluded.map(parts => parts.join("").toLowerCase());
const allowed = new Set([
  ...rules.courseRoutes.map(name => "/api/enrollment/" + name),
  ...rules.courseReads.map(name => "/xsxk/" + name),
]);

export function assertPublic(content) {
  const text = typeof content === "string" ? content : content.toString("utf8");
  const lowered = text.toLowerCase();
  for (const term of excluded) {
    if (lowered.includes(term)) throw new Error("发现非公开功能标识，已停止打包");
  }
  if (!Buffer.isBuffer(content)) {
    for (const [route] of text.matchAll(/\/(?:api\/enrollment|xsxk)\/[\w./-]+/g)) {
      if (!allowed.has(route)) throw new Error("发现未核准的课程接口，已停止打包");
    }
  } else {
    // Release builds merge Rust string literals, sometimes without any
    // delimiter. Check every offset independently. Exact boundaries are
    // enforced on source and JS, and via the live router contract test.
    const root = "/api/enrollment";
    for (const prefix of [root + "/", "/xsxk/"]) {
      for (let i = text.indexOf(prefix); i >= 0; i = text.indexOf(prefix, i + 1)) {
        if (prefix === root + "/" && text.startsWith("/api/", i + root.length)) continue;
        if (![...allowed].some(route => text.startsWith(route, i))) {
          throw new Error("原生程序含未核准的课程接口，已停止打包");
        }
      }
    }
    for (const parts of rules.excluded) {
      if (content.includes(Buffer.from(parts.join(""), "utf16le")))
        throw new Error("发现非公开功能标识，已停止打包");
    }
  }
}

export function checkFile(path) {
  if (!lstatSync(path).isFile()) throw new Error("打包输入必须是普通文件");
  assertPublic(basename(path));
  assertPublic(readFileSync(path));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length < 3) throw new Error("请指定构建产物");
  for (const path of process.argv.slice(2)) checkFile(path);
}
