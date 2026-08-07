import { pathToFileURL } from "node:url";

import { LOCAL_DOMAIN_PATHS, authorizeRootCommand } from "./install-local-domain.mjs";

export function createRootUninstaller() {
  const support = LOCAL_DOMAIN_PATHS.support;
  const stage = "/private/var/tmp/cn.local.grade-archive-uninstall.$$";
  const lines = [
    "#!/bin/sh",
    "set -eu",
    "umask 077",
    "/bin/mkdir -m 700 " + stage,
    "trap '/bin/rm -rf " + stage + "' EXIT",
    "/bin/launchctl bootout system " + JSON.stringify(LOCAL_DOMAIN_PATHS.daemon) + " 2>/dev/null || true",
    "/usr/bin/awk '",
    '  $0 == "# BEGIN BJUT APP" { managed = 1; next }',
    '  $0 == "# END BJUT APP" { managed = 0; next }',
    "  !managed { print }",
    "' /etc/hosts > " + stage + "/hosts.next",
    "/usr/bin/install -o root -g wheel -m 644 " + stage + "/hosts.next /etc/hosts",
    "/usr/bin/awk '",
    '  $0 == "# BEGIN BJUT APP" { managed = 1; next }',
    '  $0 == "# END BJUT APP" { managed = 0; next }',
    "  !managed { print }",
    "' /etc/sudoers > " + stage + "/sudoers.next",
    "/usr/sbin/visudo -cf " + stage + "/sudoers.next",
    "/usr/bin/install -o root -g wheel -m 440 " + stage + "/sudoers.next /etc/sudoers",
    "/bin/rm -f " + JSON.stringify(LOCAL_DOMAIN_PATHS.helper) + " " + JSON.stringify(LOCAL_DOMAIN_PATHS.daemon) + " /etc/sudoers.d/cn.local.grade-archive-domain /etc/sudoers.d/cn_local_grade_archive_domain",
    "/bin/rm -rf " + JSON.stringify(support),
    "/usr/bin/dscacheutil -flushcache",
    "/usr/bin/killall -HUP mDNSResponder 2>/dev/null || true",
    "",
  ];
  return lines.join("\n");
}

export function uninstallLocalDomain() {
  if (process.platform !== "darwin") throw new Error("本地域名卸载仅支持 macOS");
  authorizeRootCommand(createRootUninstaller());
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  uninstallLocalDomain();
  console.log("本地域名已卸载");
}
