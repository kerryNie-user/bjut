import { describe, expect, it } from "vitest";

import { CredentialStoreError } from "../../../src/domain/errors.js";
import { KeychainCredentialStore, SecurityCommandError } from "./keychain.js";

describe("KeychainCredentialStore", () => {
  it("uses security arguments without constructing a shell command", async () => {
    const calls: string[][] = [];
    const store = new KeychainCredentialStore(async (args) => {
      calls.push([...args]);
      return { stdout: args[0] === "find-generic-password" ? "secret\n" : "" };
    });

    await store.save("student", "secret");

    expect(calls[0]).toEqual([
      "add-generic-password",
      "-U",
      "-s",
      "cn.local.grade-archive",
      "-a",
      "student",
      "-w",
      "secret",
    ]);
    await expect(store.has("student")).resolves.toBe(true);
  });

  it("returns false only for the keychain item-not-found exit code", async () => {
    const store = new KeychainCredentialStore(async () => {
      throw new SecurityCommandError(44, "item not found");
    });

    await expect(store.has("student")).resolves.toBe(false);
  });

  it("propagates other keychain failures as a typed error", async () => {
    const store = new KeychainCredentialStore(async () => {
      throw new SecurityCommandError(36, "interaction not allowed");
    });

    await expect(store.has("student")).rejects.toBeInstanceOf(CredentialStoreError);
  });
});
