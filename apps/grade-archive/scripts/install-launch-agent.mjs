import { project } from "./build-server.mjs";

switch (process.platform) {
  case "darwin":
    (await import("./macos/install-launch-agent.mjs")).installLaunchAgent();
    break;
  case "win32":
    (await import("./windows/install-windows-service.mjs")).installWindowsService(project);
    (await import("./windows/domain.mjs")).installWindowsLocalDomain(project);
    break;
  case "linux":
    (await import("./ubuntu/service.mjs")).install();
    break;
  default:
    throw new Error("不支持当前系统");
}
