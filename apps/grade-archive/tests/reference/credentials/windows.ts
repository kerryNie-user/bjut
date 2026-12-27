import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { CredentialStoreError } from "../../../src/domain/errors.js";
import { userDataDirectory } from "../platform/paths.js";
import type { CredentialStore } from "./keychain.js";

const execFileAsync = promisify(execFile);

type CredentialFile = Record<string, string>;

const protectCommand = [
  "Add-Type -AssemblyName System.Security;",
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(",
  "[Text.Encoding]::UTF8.GetBytes($env:GRADE_ARCHIVE_CREDENTIAL),$null,",
  "[Security.Cryptography.DataProtectionScope]::CurrentUser))",
].join("");
const unprotectCommand = [
  "Add-Type -AssemblyName System.Security;",
  "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(",
  "[Convert]::FromBase64String($env:GRADE_ARCHIVE_CREDENTIAL),$null,",
  "[Security.Cryptography.DataProtectionScope]::CurrentUser))",
].join("");

async function runPowerShell(command: string, credential: string): Promise<string> {
  const result = await execFileAsync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", windowsHide: true, env: { ...process.env, GRADE_ARCHIVE_CREDENTIAL: credential } },
  );
  return result.stdout.trimEnd();
}

export class WindowsCredentialStore implements CredentialStore {
  constructor(private readonly path = join(userDataDirectory("GradeArchive"), "credentials.json")) {}

  async save(username: string, password: string): Promise<void> {
    try {
      const encrypted = await runPowerShell(protectCommand, password);
      if (encrypted.length === 0) throw new Error("DPAPI returned an empty value");
      const credentials = await this.readFile();
      credentials[username] = encrypted;
      await this.writeFile(credentials);
    } catch (error) {
      throw new CredentialStoreError("无法写入 Windows 凭据", { cause: error });
    }
  }

  async read(username: string): Promise<string> {
    try {
      const encrypted = (await this.readFile())[username];
      if (encrypted === undefined) throw new CredentialStoreError("未找到保存的密码");
      const password = await runPowerShell(unprotectCommand, encrypted);
      if (password.length === 0) throw new CredentialStoreError("Windows 凭据返回了空密码");
      return password;
    } catch (error) {
      if (error instanceof CredentialStoreError) throw error;
      throw new CredentialStoreError("无法读取 Windows 凭据", { cause: error });
    }
  }

  async has(username: string): Promise<boolean> {
    return Object.hasOwn(await this.readFile(), username);
  }

  async delete(username: string): Promise<void> {
    const credentials = await this.readFile();
    if (!Object.hasOwn(credentials, username)) return;
    delete credentials[username];
    await this.writeFile(credentials);
  }

  private async readFile(): Promise<CredentialFile> {
    try {
      return JSON.parse(await readFile(this.path, "utf8")) as CredentialFile;
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return {};
      throw error;
    }
  }

  private async writeFile(credentials: CredentialFile): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const nextPath = `${this.path}.next`;
    try {
      await writeFile(nextPath, `${JSON.stringify(credentials)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(nextPath, this.path);
    } finally {
      await rm(nextPath, { force: true });
    }
  }
}
