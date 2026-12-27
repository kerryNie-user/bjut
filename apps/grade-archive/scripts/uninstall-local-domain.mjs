if (process.platform === "win32") {
  (await import("./windows/domain.mjs")).uninstallWindowsDomain();
} else if (process.platform === "darwin") {
  (await import("./macos/uninstall-local-domain.mjs")).uninstallLocalDomain();
} else if (process.platform === "linux") {
  (await import("./ubuntu/service.mjs")).domain(false);
}
