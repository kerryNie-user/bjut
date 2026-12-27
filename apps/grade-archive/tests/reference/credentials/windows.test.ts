import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { WindowsCredentialStore } from "./windows.js";

const path = join(tmpdir(), `grade-archive-credentials-${process.pid}.json`);

afterEach(async () => rm(path, { force: true }));

describe.skipIf(process.platform !== "win32")("WindowsCredentialStore", () => {
  it("stores passwords with DPAPI and removes them", async () => {
    const store = new WindowsCredentialStore(path);

    await store.save("student", "test-password");

    await expect(store.has("student")).resolves.toBe(true);
    await expect(store.read("student")).resolves.toBe("test-password");
    await store.delete("student");
    await expect(store.has("student")).resolves.toBe(false);
  });
});
