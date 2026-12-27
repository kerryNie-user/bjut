if (process.platform === "win32") {
  (await import("./windows/uninstall-windows-service.mjs")).uninstallWindowsService();
} else if (process.platform === "darwin") {
  await import("./macos/uninstall-launch-agent.mjs");
} else if (process.platform === "linux") {
  (await import("./ubuntu/service.mjs")).uninstall();
}
