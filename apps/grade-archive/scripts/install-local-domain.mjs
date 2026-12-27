import { project } from "./build-server.mjs";

if (process.platform === "win32") {
  (await import("./windows/domain.mjs")).installWindowsLocalDomain(project);
} else if (process.platform === "darwin") {
  (await import("./macos/install-local-domain.mjs")).installLocalDomain(project);
} else if (process.platform === "linux") {
  (await import("./ubuntu/service.mjs")).domain(true);
}
