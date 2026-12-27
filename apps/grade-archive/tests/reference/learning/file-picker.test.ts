import { join, resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { chooseLearningFile, revealLearningFile } from "./file-picker.js";

const run = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: run });
  return { execFile, default: { execFile } };
});

beforeEach(() => { run.mockReset(); });

it("uses only the native selection and keeps spaces in the file name", async () => {
  const path = join(resolve("."), "课程 01.pdf ");
  run.mockResolvedValue({ stdout: path + "\n" });
  expect(await chooseLearningFile()).toBe(path);
  expect(run).toHaveBeenCalledTimes(1);
});

it("does not associate a cancelled or invalid selection", async () => {
  run.mockResolvedValueOnce({ stdout: "\n" }).mockResolvedValueOnce({ stdout: "relative.txt" });
  expect(await chooseLearningFile()).toBeNull();
  await expect(chooseLearningFile()).rejects.toThrow("无法打开");
});

it("does not expose operating system errors or local paths", async () => {
  run.mockRejectedValueOnce({ killed: true }).mockRejectedValue(new Error("/private/path"));
  await expect(chooseLearningFile()).rejects.toThrow("超时");
  await expect(chooseLearningFile()).rejects.toThrow("无法打开");
  await expect(revealLearningFile(resolve("a.pdf"))).rejects.toThrow("无法在文件夹中显示");
});

it("passes the location as a separate argument and never runs a shell command", async () => {
  const folder = resolve("课程 & ' 1");
  const path = join(folder, "课件$(abc).pdf");
  await expect(revealLearningFile("a.pdf")).rejects.toThrow("路径无效");
  expect(run).not.toHaveBeenCalled();
  await revealLearningFile(path);
  const [command, args, options] = run.mock.calls[0]!;
  expect(command).not.toContain(path);
  expect(args).toContain(process.platform === "linux" ? folder : path);
  expect(options.shell).toBeUndefined();
});
