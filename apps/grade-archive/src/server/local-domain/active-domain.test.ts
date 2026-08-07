import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readActiveLocalDomain } from "./active-domain.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("readActiveLocalDomain", () => {
  it("uses bjut.com before the privileged helper is installed", () => {
    expect(readActiveLocalDomain("/missing/bjut-domain")).toBe("bjut.com");
  });

  it("reads and validates the root-owned active domain", () => {
    const root = mkdtempSync(join(tmpdir(), "active-domain-"));
    roots.push(root);
    const path = join(root, "domain");
    writeFileSync(path, "GRADES.BJUT.LOCAL\n");
    expect(readActiveLocalDomain(path)).toBe("grades.bjut.local");
    writeFileSync(path, "http://attacker.example\n");
    expect(() => readActiveLocalDomain(path)).toThrow("本地域名无效");
  });
});
