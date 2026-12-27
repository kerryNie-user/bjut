import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";

import { createHttpdConfig, createLaunchDaemonPlist, createRootInstaller, createSudoersEntry } from "./macos/install-local-domain.mjs";
import { windowsHostsMapsDomain } from "./windows/domain.mjs";
import { createRootUninstaller } from "./macos/uninstall-local-domain.mjs";

const run = promisify(execFile);

test("generated system files keep the proxy local and privilege narrow", () => {
  const config = createHttpdConfig("kerry-mac", "staff", "/Library/Application Support/BJUTApp");
  assert.match(config, /Listen 127\.0\.0\.1:80/);
  assert.match(config, /ProxyPreserveHost On/);
  assert.match(config, /LoadModule authz_core_module/);
  assert.match(config, /<Proxy "\*">\s*Require all granted\s*<\/Proxy>/);
  assert.match(config, /ProxyPass \/ http:\/\/127\.0\.0\.1:4319\//);
  assert.doesNotMatch(config, /0\.0\.0\.0/);

  const plist = createLaunchDaemonPlist("/Library/Application Support/BJUTApp/httpd.conf");
  assert.match(plist, /<string>\/usr\/sbin\/httpd<\/string>/);
  assert.match(plist, /<string>-DFOREGROUND<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);

  assert.equal(
    createSudoersEntry("kerry-mac"),
    "kerry-mac ALL=(root) NOPASSWD: /Library/PrivilegedHelperTools/cn.local.grade-archive-domain\n",
  );
});

test("recognizes an existing Windows localhost mapping", () => {
  const hosts = "127.0.0.1 localhost\r\n127.0.0.1 bjut.com www.bjut.com # managed\r\n";
  assert.equal(windowsHostsMapsDomain(hosts, "bjut.com"), true);
  assert.equal(windowsHostsMapsDomain(hosts, "other.test"), false);
});

test("installer carries immutable inline payloads into a root-owned stage", () => {
  const script = createRootInstaller({
    helper: "helper payload",
    config: "httpd payload",
    plist: "plist payload",
    sudoers: createSudoersEntry("kerry-mac"),
  });
  assert.doesNotMatch(script, /bjut-local-domain-|\/tmp\/bjut-domain-stage/);
  assert.match(script, new RegExp(Buffer.from("helper payload").toString("base64")));
  assert.match(script, new RegExp(Buffer.from(createSudoersEntry("kerry-mac")).toString("base64")));
  assert.match(script, /# BEGIN BJUT APP[\s\S]*sudoers\.rule[\s\S]*# END BJUT APP/);
  assert.doesNotMatch(script, /@includedir/);
  assert.match(script, /visudo -cf .*sudoers\.next/);
  assert.match(script, /domain='bjut\.com'[\s\S]*domain\"/);
});

test("generated root scripts pass shell syntax validation", { skip: process.platform === "win32" }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-root-script-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const installPath = join(root, "install.sh");
  const uninstallPath = join(root, "uninstall.sh");
  await writeFile(installPath, createRootInstaller({
    helper: "#!/bin/sh\nexit 0\n",
    config: "httpd",
    plist: "plist",
    sudoers: createSudoersEntry("kerry-mac"),
  }));
  await writeFile(uninstallPath, createRootUninstaller());

  await run("/bin/sh", ["-n", installPath]);
  await run("/bin/sh", ["-n", uninstallPath]);
});

test("uninstaller removes every privileged artifact and managed block", () => {
  const script = createRootUninstaller();
  assert.match(script, /launchctl bootout system/);
  assert.match(script, /cn\.local\.grade-archive-domain/);
  assert.match(script, /# BEGIN BJUT APP/);
  assert.match(script, /visudo -cf/);
  assert.match(script, /Application Support\/BJUTApp/);
});

test("macOS Apache accepts the generated proxy configuration", { skip: process.platform !== "darwin" }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-httpd-config-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, "httpd.conf");
  await writeFile(configPath, createHttpdConfig(process.env.USER, "staff", root));

  const result = await run("/usr/sbin/httpd", ["-t", "-f", configPath]);

  assert.match(`${result.stdout}${result.stderr}`, /Syntax OK/);
});

test("domain helper replaces only its managed hosts block", { skip: process.platform === "win32" }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-domain-helper-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const hosts = join(root, "etc", "hosts");
  await mkdir(dirname(hosts), { recursive: true });
  await writeFile(hosts, "127.0.0.1 localhost\n# BEGIN BJUT APP\n127.0.0.1 old.local\n# END BJUT APP\n10.0.0.1 intranet\n");

  await run("/bin/sh", [join(import.meta.dirname, "macos/local-domain-helper.sh"), "apply", "bjut.com"], {
    env: { ...process.env, BJUT_HELPER_TEST_ROOT: root },
  });

  assert.equal(
    await readFile(hosts, "utf8"),
    "127.0.0.1 localhost\n10.0.0.1 intranet\n# BEGIN BJUT APP\n127.0.0.1 bjut.com\n# END BJUT APP\n",
  );
  await assert.rejects(
    run("/bin/sh", [join(import.meta.dirname, "macos/local-domain-helper.sh"), "apply", "http://evil.test"], {
      env: { ...process.env, BJUT_HELPER_TEST_ROOT: root },
    }),
  );
});
