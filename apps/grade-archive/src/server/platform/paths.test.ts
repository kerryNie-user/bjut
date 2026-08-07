import { describe, expect, it } from "vitest";

import { userDataDirectory } from "./paths.js";

describe("userDataDirectory", () => {
  it("keeps the existing macOS Application Support location", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "darwin",
      home: "/Users/student",
      env: {},
    })).toBe("/Users/student/Library/Application Support/GradeArchive");
  });

  it("uses Local AppData on Windows", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "win32",
      home: "C:\\Users\\student",
      env: { LOCALAPPDATA: "D:\\LocalData", APPDATA: "D:\\RoamingData" },
    })).toBe("D:\\LocalData\\GradeArchive");
  });

  it("falls back to the standard user-local Windows directory", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "win32",
      home: "C:\\Users\\student",
      env: {},
    })).toBe("C:\\Users\\student\\AppData\\Local\\GradeArchive");
  });

  it("uses roaming AppData when Local AppData is unavailable", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "win32",
      home: "C:\\Users\\student",
      env: { APPDATA: "D:\\RoamingData" },
    })).toBe("D:\\RoamingData\\GradeArchive");
  });

  it("uses XDG_DATA_HOME on Linux", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "linux",
      home: "/home/student",
      env: { XDG_DATA_HOME: "/data/student" },
    })).toBe("/data/student/GradeArchive");
  });

  it("falls back to ~/.local/share on Linux and other Unix systems", () => {
    expect(userDataDirectory("GradeArchive", {
      platform: "linux",
      home: "/home/student",
      env: {},
    })).toBe("/home/student/.local/share/GradeArchive");
  });
});
