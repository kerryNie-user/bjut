if (process.platform === "win32") {
  (await import("./windows/domain.mjs")).uninstallWindowsDomain();
} else if (process.platform === "darwin") {
  (await import("./macos/uninstall-local-domain.mjs")).uninstallLocalDomain();
} else {
  throw new Error("不支持当前系统");
}
