import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix } from "node:path";

export const label = "cn.local.grade-archive";

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function createLaunchAgentPlist(nodePath, projectRoot) {
  const support = posix.join(homedir(), "Library", "Application Support", "GradeArchive");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(nodePath)}</string>
    <string>${xml(posix.join(projectRoot, "dist-server", "server", "index.js"))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(projectRoot)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>GRADE_ARCHIVE_SERVE_STATIC</key><string>1</string>
    <key>NODE_EXTRA_CA_CERTS</key><string>${xml(posix.join(projectRoot, "certificates", "globalsign-rsa-ov-ssl-ca-2018.pem"))}</string>
    <key>BJUT_NODE_PATH</key><string>${xml(nodePath)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(posix.join(support, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(posix.join(support, "server-error.log"))}</string>
</dict></plist>\n`;
}

const legacyNetworkLabel = "cn.edu.bjut.network.autologin";

export function disableLegacyNetworkAgent({ home = homedir(), uid = process.getuid(), run = execFileSync } = {}) {
  const service = `gui/${uid}/${legacyNetworkLabel}`;
  const plistPath = join(home, "Library", "LaunchAgents", `${legacyNetworkLabel}.plist`);
  let loaded = false;
  try {
    run("/bin/launchctl", ["print", service], { stdio: "ignore" });
    loaded = true;
  } catch (error) {
    if (![3, 113].includes(Number(error?.status))) throw error;
  }
  if (loaded) run("/bin/launchctl", ["bootout", service], { stdio: "inherit" });
  // Do not remove its registration if stopping the loaded job failed.
  rmSync(plistPath, { force: true });
  return plistPath;
}
