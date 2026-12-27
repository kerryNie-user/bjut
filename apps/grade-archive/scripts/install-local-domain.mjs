import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LOCAL_DOMAIN_PATHS = {
  helper: "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain",
  support: "/Library/Application Support/BJUTApp",
  daemon: "/Library/LaunchDaemons/cn.local.grade-archive-http.plist",
  sudoers: "/etc/sudoers",
  legacySudoers: "/etc/sudoers.d/cn.local.grade-archive-domain",
};
const label = "cn.local.grade-archive-http";

function xml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function createHttpdConfig(username, group, support = LOCAL_DOMAIN_PATHS.support) {
  return [
    'ServerRoot "/usr"',
    'DefaultRuntimeDir "/private/var/run"',
    'PidFile "/private/var/run/' + label + '.pid"',
    "Listen 127.0.0.1:80",
    "LoadModule mpm_prefork_module /usr/libexec/apache2/mod_mpm_prefork.so",
    "LoadModule unixd_module /usr/libexec/apache2/mod_unixd.so",
    "LoadModule authz_core_module /usr/libexec/apache2/mod_authz_core.so",
    "LoadModule proxy_module /usr/libexec/apache2/mod_proxy.so",
    "LoadModule proxy_http_module /usr/libexec/apache2/mod_proxy_http.so",
    "User " + username,
    "Group " + group,
    "ServerName localhost",
    'ErrorLog "' + support + '/httpd-error.log"',
    "LogLevel warn",
    "ProxyRequests Off",
    "ProxyPreserveHost On",
    '<Proxy "*">',
    "  Require all granted",
    "</Proxy>",
    "ProxyPass / http://127.0.0.1:4319/",
    "ProxyPassReverse / http://127.0.0.1:4319/",
    "",
  ].join("\n");
}

export function createLaunchDaemonPlist(configPath = join(LOCAL_DOMAIN_PATHS.support, "httpd.conf")) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    "<plist version=\"1.0\"><dict>",
    "  <key>Label</key><string>" + label + "</string>",
    "  <key>ProgramArguments</key><array>",
    "    <string>/usr/sbin/httpd</string><string>-f</string><string>" + xml(configPath) + "</string><string>-DFOREGROUND</string>",
    "  </array>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><true/>",
    "</dict></plist>",
    "",
  ].join("\n");
}

export function createSudoersEntry(username) {
  return username + " ALL=(root) NOPASSWD: " + LOCAL_DOMAIN_PATHS.helper + "\n";
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

function appleScriptString(value) {
  return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
}

function base64(value) {
  return Buffer.from(value, "utf8").toString("base64");
}

function decodePayload(value, target) {
  return "/usr/bin/printf '%s' '" + base64(value) + "' | /usr/bin/base64 -D > " + target;
}

export function createRootInstaller({ helper, config, plist, sudoers }) {
  const support = LOCAL_DOMAIN_PATHS.support;
  const lines = [
    "#!/bin/sh",
    "set -eu",
    "umask 077",
    "/bin/mkdir -p " + shellQuote(support) + " /Library/PrivilegedHelperTools /Library/LaunchDaemons",
    "/usr/sbin/chown root:wheel " + shellQuote(support),
    "/bin/chmod 755 " + shellQuote(support),
    "stage=" + shellQuote(support + "/install.") + "$$",
    '/bin/mkdir -m 700 "$stage"',
    "trap '/bin/rm -rf \"$stage\"' EXIT",
    decodePayload(helper, '"$stage/domain-helper"'),
    decodePayload(config, '"$stage/httpd.conf"'),
    decodePayload(plist, '"$stage/launch-daemon.plist"'),
    ...(sudoers ? [decodePayload(sudoers, '"$stage/sudoers.rule"')] : []),
    '/bin/sh -n "$stage/domain-helper"',
    '/usr/sbin/httpd -t -f "$stage/httpd.conf"',
    '/usr/bin/plutil -lint "$stage/launch-daemon.plist" >/dev/null',
    ...(sudoers ? [
      "/usr/bin/awk '",
      '  $0 == "# BEGIN BJUT APP" { managed = 1; next }',
      '  $0 == "# END BJUT APP" { managed = 0; next }',
      "  !managed { print }",
      "' " + shellQuote(LOCAL_DOMAIN_PATHS.sudoers) + ' > "$stage/sudoers.next"',
      "/usr/bin/printf '%s\\n' '# BEGIN BJUT APP' >> \"$stage/sudoers.next\"",
      '/bin/cat "$stage/sudoers.rule" >> "$stage/sudoers.next"',
      "/usr/bin/printf '%s\\n' '# END BJUT APP' >> \"$stage/sudoers.next\"",
      '/usr/sbin/visudo -cf "$stage/sudoers.next"',
    ] : []),
    '/usr/bin/install -o root -g wheel -m 755 "$stage/domain-helper" ' + shellQuote(LOCAL_DOMAIN_PATHS.helper),
    '/usr/bin/install -o root -g wheel -m 644 "$stage/httpd.conf" ' + shellQuote(support + "/httpd.conf"),
    '/usr/bin/install -o root -g wheel -m 644 "$stage/launch-daemon.plist" ' + shellQuote(LOCAL_DOMAIN_PATHS.daemon),
    ...(sudoers ? [
      '/usr/bin/install -o root -g wheel -m 440 "$stage/sudoers.next" ' + shellQuote(LOCAL_DOMAIN_PATHS.sudoers),
      "/bin/rm -f " + shellQuote(LOCAL_DOMAIN_PATHS.legacySudoers) + " /etc/sudoers.d/cn_local_grade_archive_domain",
    ] : []),
    "domain='bjut.com'",
    "if [ -s " + shellQuote(support + "/domain") + " ]; then domain=$(/bin/cat " + shellQuote(support + "/domain") + "); fi",
    shellQuote(LOCAL_DOMAIN_PATHS.helper) + ' apply "$domain"',
    "/bin/launchctl bootout system " + shellQuote(LOCAL_DOMAIN_PATHS.daemon) + " 2>/dev/null || true",
    "/bin/launchctl bootstrap system " + shellQuote(LOCAL_DOMAIN_PATHS.daemon),
    "",
  ];
  return lines.join("\n");
}

export function authorizeRootCommand(command) {
  execFileSync("/usr/bin/osascript", ["-e", "do shell script " + appleScriptString(command) + " with administrator privileges"], {
    stdio: "inherit",
  });
}

export function windowsHostsMapsDomain(contents, domain) {
  return String(contents).split(/\r?\n/).some((line) => {
    const fields = line.replace(/#.*/, "").trim().split(/\s+/);
    return fields[0] === "127.0.0.1" && fields.slice(1).includes(domain);
  });
}

export function installWindowsLocalDomain(projectRoot, domain = "bjut.com") {
  const hostsPath = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "drivers", "etc", "hosts");
  try {
    if (windowsHostsMapsDomain(readFileSync(hostsPath, "utf8"), domain)) return;
  } catch {
    // Let the elevated script report the actionable hosts error.
  }
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(projectRoot, "scripts", "set-local-domain.ps1"),
    "-Domain",
    domain,
  ], { stdio: "inherit", windowsHide: true });
}

export function installLocalDomain(projectRoot = join(dirname(fileURLToPath(import.meta.url)), ".."), { allowPasswordlessChanges = true } = {}) {
  if (process.platform === "win32") return installWindowsLocalDomain(projectRoot);
  if (process.platform !== "darwin") throw new Error("本地域名安装仅支持 macOS");
  const username = userInfo().username;
  const group = execFileSync("/usr/bin/id", ["-gn", username], { encoding: "utf8" }).trim();
  if (!/^[a-z_][a-z0-9_-]*$/i.test(username) || !/^[a-z_][a-z0-9_-]*$/i.test(group)) throw new Error("macOS 用户名或用户组包含不支持的字符");
  const helper = readFileSync(join(projectRoot, "scripts", "local-domain-helper.sh"), "utf8");
  authorizeRootCommand(createRootInstaller({
    helper,
    config: createHttpdConfig(username, group),
    plist: createLaunchDaemonPlist(),
    sudoers: allowPasswordlessChanges ? createSudoersEntry(username) : undefined,
  }));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  installLocalDomain();
  console.log("本地域名已安装：http://bjut.com");
}
