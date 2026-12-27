import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { project } from "../build-server.mjs";

const run = (cmd, args) => execFileSync(cmd, args, { cwd: project, stdio: "inherit" });
export function install() {
  run("bash", ["scripts/ubuntu/build.sh"]);
  const arch = execFileSync("dpkg", ["--print-architecture"], { encoding: "utf8" }).trim();
  const version = JSON.parse(readFileSync(resolve(project, "package.json"))).version;
  run("sudo", ["apt", "install", resolve(project, "../../outputs/release/BJUT-" + version + "-Ubuntu-" + arch + ".deb")]);
}
export function uninstall() {
  run("sudo", ["apt", "remove", "bjut"]);
}
export function domain(enable) {
  const server = "/usr/lib/bjut/bjut-server";
  if (existsSync(server)) run("sudo", [server, enable ? "--apply-domain" : "--remove-domain"]);
  else if (enable) throw new Error("请先安装 BJUT");
}
