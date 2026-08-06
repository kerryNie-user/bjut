import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";

import { SUDOERS_PATH, createHttpdConfig, createLaunchDaemonPlist, createRootInstaller, createSudoersEntry } from "./install-local-domain.mjs";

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
  assert.doesNotMatch(basename(SUDOERS_PATH), /\./);
});

test("installer enables the sudoers directory and validates the complete policy", () => {
  const script = createRootInstaller("/tmp/bjut-domain-stage");
  assert.match(script, /@includedir \/etc\/sudoers\.d/);
  assert.match(script, /visudo -cf .*sudoers\.next/);
});

test("macOS Apache accepts the generated proxy configuration", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-httpd-config-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, "httpd.conf");
  await writeFile(configPath, createHttpdConfig(process.env.USER, "staff", root));

  const result = await run("/usr/sbin/httpd", ["-t", "-f", configPath]);

  assert.match(`${result.stdout}${result.stderr}`, /Syntax OK/);
});

test("domain helper replaces only its managed hosts block", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grade-domain-helper-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const hosts = join(root, "etc", "hosts");
  await mkdir(dirname(hosts), { recursive: true });
  await writeFile(hosts, "127.0.0.1 localhost\n# BEGIN BJUT APP\n127.0.0.1 old.local\n# END BJUT APP\n10.0.0.1 intranet\n");

  await run("/bin/sh", [join(import.meta.dirname, "local-domain-helper.sh"), "apply", "bjut.com"], {
    env: { ...process.env, BJUT_HELPER_TEST_ROOT: root },
  });

  assert.equal(
    await readFile(hosts, "utf8"),
    "127.0.0.1 localhost\n10.0.0.1 intranet\n# BEGIN BJUT APP\n127.0.0.1 bjut.com\n# END BJUT APP\n",
  );
  await assert.rejects(
    run("/bin/sh", [join(import.meta.dirname, "local-domain-helper.sh"), "apply", "http://evil.test"], {
      env: { ...process.env, BJUT_HELPER_TEST_ROOT: root },
    }),
  );
});
