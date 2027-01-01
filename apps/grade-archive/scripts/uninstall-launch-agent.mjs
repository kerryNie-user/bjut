if (process.platform === "win32") {
  (await import("./windows/uninstall-windows-service.mjs")).uninstallWindowsService();
} else if (process.platform === "darwin") {
  await import("./macos/uninstall-launch-agent.mjs");
} else {
  throw new Error("不支持当前系统");
}
