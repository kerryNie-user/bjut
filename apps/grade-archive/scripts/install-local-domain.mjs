import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const label = "cn.local.grade-archive-http";
const helperPath = "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain";
const supportPath = "/Library/Application Support/BJUTApp";
const daemonPath = `/Library/LaunchDaemons/${label}.plist`;
export const SUDOERS_PATH = "/etc/sudoers.d/cn_local_grade_archive_domain";
const legacySudoersPath = "/etc/sudoers.d/cn.local.grade-archive-domain";

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function createHttpdConfig(username, group, support = supportPath) {
  return `ServerRoot "/usr"
DefaultRuntimeDir "/private/var/run"
PidFile "/private/var/run/${label}.pid"
Listen 127.0.0.1:80
LoadModule mpm_prefork_module /usr/libexec/apache2/mod_mpm_prefork.so
LoadModule unixd_module /usr/libexec/apache2/mod_unixd.so
LoadModule authz_core_module /usr/libexec/apache2/mod_authz_core.so
LoadModule proxy_module /usr/libexec/apache2/mod_proxy.so
LoadModule proxy_http_module /usr/libexec/apache2/mod_proxy_http.so
User ${username}
Group ${group}
ServerName localhost
ErrorLog "${support}/httpd-error.log"
LogLevel warn
ProxyRequests Off
ProxyPreserveHost On
<Proxy "*">
  Require all granted
</Proxy>
ProxyPass / http://127.0.0.1:4319/
ProxyPassReverse / http://127.0.0.1:4319/
`;
}

export function createLaunchDaemonPlist(configPath = join(supportPath, "httpd.conf")) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>/usr/sbin/httpd</string><string>-f</string><string>${xml(configPath)}</string><string>-DFOREGROUND</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
`;
}

export function createSudoersEntry(username) {
  return `${username} ALL=(root) NOPASSWD: ${helperPath}\n`;
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function appleScriptString(value) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function createRootInstaller(stage) {
  const stagedHelper = join(stage, "domain-helper");
  const stagedConfig = join(stage, "httpd.conf");
  const stagedPlist = join(stage, "launch-daemon.plist");
  const stagedSudoers = join(stage, "sudoers");
  return `#!/bin/sh
set -eu
/bin/mkdir -p ${shellQuote(supportPath)} /Library/PrivilegedHelperTools /Library/LaunchDaemons /etc/sudoers.d
/usr/sbin/visudo -cf ${shellQuote(stagedSudoers)}
/usr/bin/install -o root -g wheel -m 755 ${shellQuote(stagedHelper)} ${shellQuote(helperPath)}
/usr/bin/install -o root -g wheel -m 644 ${shellQuote(stagedConfig)} ${shellQuote(join(supportPath, "httpd.conf"))}
/usr/bin/install -o root -g wheel -m 644 ${shellQuote(stagedPlist)} ${shellQuote(daemonPath)}
/usr/bin/install -o root -g wheel -m 440 ${shellQuote(stagedSudoers)} ${shellQuote(SUDOERS_PATH)}
/bin/rm -f ${shellQuote(legacySudoersPath)}
/bin/rm -f ${shellQuote(join(supportPath, "sudoers.next"))}
/usr/bin/awk '
  $0 == "# BEGIN BJUT APP" { managed = 1; next }
  $0 == "# END BJUT APP" { managed = 0; next }
  !managed { print }
' /etc/sudoers > ${shellQuote(join(supportPath, "sudoers.next"))}
if ! /usr/bin/grep -Eq '^[[:space:]]*@includedir[[:space:]]+/etc/sudoers\.d[[:space:]]*$' ${shellQuote(join(supportPath, "sudoers.next"))}; then
  printf '\\n# BEGIN BJUT APP\\n@includedir /etc/sudoers.d\\n# END BJUT APP\\n' >> ${shellQuote(join(supportPath, "sudoers.next"))}
fi
/usr/sbin/visudo -cf ${shellQuote(join(supportPath, "sudoers.next"))}
/usr/bin/install -o root -g wheel -m 440 ${shellQuote(join(supportPath, "sudoers.next"))} /etc/sudoers
/bin/rm -f ${shellQuote(join(supportPath, "sudoers.next"))}
/usr/sbin/httpd -t -f ${shellQuote(join(supportPath, "httpd.conf"))}
${shellQuote(helperPath)} apply bjut.com
/bin/launchctl bootout system ${shellQuote(daemonPath)} 2>/dev/null || true
/bin/launchctl bootstrap system ${shellQuote(daemonPath)}
`;
}

export function installLocalDomain(projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..")) {
  if (process.platform !== "darwin") throw new Error("本地域名安装仅支持 macOS");
  const username = userInfo().username;
  const group = execFileSync("/usr/bin/id", ["-gn", username], { encoding: "utf8" }).trim();
  const stage = mkdtempSync(join(tmpdir(), "bjut-local-domain-"));
  try {
    copyFileSync(join(projectRoot, "scripts", "local-domain-helper.sh"), join(stage, "domain-helper"));
    writeFileSync(join(stage, "httpd.conf"), createHttpdConfig(username, group), "utf8");
    writeFileSync(join(stage, "launch-daemon.plist"), createLaunchDaemonPlist(), "utf8");
    writeFileSync(join(stage, "sudoers"), createSudoersEntry(username), "utf8");
    const installer = join(stage, "install.sh");
    writeFileSync(installer, createRootInstaller(stage), "utf8");
    chmodSync(installer, 0o700);
    const command = `/bin/sh ${shellQuote(installer)}`;
    execFileSync("/usr/bin/osascript", ["-e", `do shell script ${appleScriptString(command)} with administrator privileges`], {
      stdio: "inherit",
    });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  installLocalDomain();
  console.log("本地域名已安装：http://bjut.com");
}
