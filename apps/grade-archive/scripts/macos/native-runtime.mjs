import { checkFile } from "../../../../tools/check-payload.mjs";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { buildNetworkWatch } from "../../../../packages/network/scripts/build-network-watch.mjs";
import { buildWifiHelper } from "../../../../packages/network/scripts/build-wifi-helper.mjs";
import { buildNotificationHelper } from "./build-notification-helper.mjs";
import { project, serverBinary } from "../build-server.mjs";
import { createHttpdConfig, createLaunchDaemonPlist, createRootInstaller } from "./install-local-domain.mjs";

export function validatePayload(payload) {
  const rejected =
    /^(?:\.env(?:\..*)?|\.git|credentials\.json|.*\.sqlite.*|state\.json|.*\.(?:log|map|mjs|ts)|node(?:\.exe)?|node_modules|dist-server)$/i;
  for (const file of readdirSync(payload, { recursive: true, withFileTypes: true })) {
    if (file.isSymbolicLink() || rejected.test(file.name)) throw new Error("发现不应打包的文件 " + file.name);
  }
}

export function domainScript(root = project) {
  // The reverse proxy only needs to contact loopback. No access to a user's
  // home directory or passwordless administrator rule is required.
  return createRootInstaller({
    helper: readFileSync(join(root, "scripts/macos/local-domain-helper.sh"), "utf8"),
    config: createHttpdConfig("_www", "_www"),
    plist: createLaunchDaemonPlist(),
  });
}

export function buildNativeRuntime(work, resources, executable, root = project) {
  const payload = join(work, "payload");
  const app = join(payload, "app");
  const network = join(payload, "network");
  const manifest = JSON.parse(readFileSync(join(root, "package.json")));
  const run = (name, args, cwd = work) =>
    execFileSync(name, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
  for (const dir of [resources, app, network]) mkdirSync(dir, { recursive: true });
  checkFile(serverBinary(root));
  run(serverBinary(root), ["--verify-ui", join(root, "dist")]);
  cpSync(join(root, "dist"), join(app, "dist"), { recursive: true });
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ name: manifest.name, version: manifest.version, private: true }),
  );
  copyFileSync(serverBinary(root), executable);
  if (readFileSync(executable).includes(homedir() + "/")) throw new Error("请重新构建，服务中仍有本机路径");
  const linked = run("/usr/bin/otool", ["-L", executable]);
  if (
    linked
      .trim()
      .split("\n")
      .slice(1)
      .some((line) => !/^\s+\/(System|usr\/lib)\//.test(line))
  ) {
    throw new Error("Rust 服务依赖本机额外的动态库");
  }
  run("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "cn.local.grade-archive.server",
    executable,
  ]);
  if (run(executable, ["--version"]).trim() !== "BJUT " + manifest.version)
    throw new Error("请重新构建相同版本的 Rust 服务");
  buildNetworkWatch(join(network, "network-watch"));
  buildWifiHelper(join(network, "BJUT Wi-Fi.app"));
  buildNotificationHelper({root,work,resources,app});
  validatePayload(payload);
  writeFileSync(join(resources, "configure-domain.sh"), domainScript(root));
  run("/usr/bin/tar", ["-cf", join(resources, "runtime.tar"), "app", "network"], payload);
  run(executable, ["--verify-bundle", resources]);
}
