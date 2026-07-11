import { execFileSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const label = "cn.local.grade-archive";
const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
if (process.platform !== "darwin") throw new Error("launchd 卸载仅支持 macOS");
if (existsSync(plistPath)) {
  execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}`, plistPath], { stdio: "inherit" });
  unlinkSync(plistPath);
}
