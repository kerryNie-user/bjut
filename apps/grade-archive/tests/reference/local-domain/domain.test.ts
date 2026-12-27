import { describe, expect, it } from "vitest";

import { normalizeLocalDomain } from "./domain.js";

describe("normalizeLocalDomain", () => {
  it("normalizes a valid hostname", () => {
    expect(normalizeLocalDomain(" BJUT.COM ")).toBe("bjut.com");
    expect(normalizeLocalDomain("grade-archive.local")).toBe("grade-archive.local");
  });

  it.each([
    "",
    "http://bjut.com",
    "bjut.com:4319",
    "bjut.com/path",
    "127.0.0.1",
    "bjut..com",
    "-bjut.com",
    "bjut-.com",
    "bjut.com.",
    `${"a".repeat(64)}.com`,
  ])("rejects %j", (value) => {
    expect(() => normalizeLocalDomain(value)).toThrow("本地域名无效");
  });
});
