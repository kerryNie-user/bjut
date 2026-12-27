import { execFileSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const label = "cn.local.grade-archive";
const plistPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
if (existsSync(plistPath)) {
  execFileSync("/bin/launchctl", ["bootout", `gui/${process.getuid()}`, plistPath], { stdio: "inherit" });
  unlinkSync(plistPath);
}
