import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    join(projectRoot, "scripts", "windows", "set-local-domain.ps1"),
    "-Domain",
    domain,
  ], { stdio: "inherit", windowsHide: true });
}

export function uninstallWindowsDomain() {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    join(import.meta.dirname, "set-local-domain.ps1"), "-Remove"], { stdio: "inherit", windowsHide: true });
}
