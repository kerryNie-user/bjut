import { execFileSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { uninstallWindowsService } from "./uninstall-windows-service.mjs";

const label = "cn.local.grade-archive";
const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
if (process.platform === "win32") {
  uninstallWindowsService();
} else if (process.platform === "darwin" && existsSync(plistPath)) {
  execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}`, plistPath], { stdio: "inherit" });
  unlinkSync(plistPath);
}
