#!/usr/bin/env node

import { LoginService } from "../src/login-service.mjs";
import { runNetworkApi } from "../src/api.mjs";
import { installClashExitHandlers } from "../src/prepare-campus.mjs";
import { restoreClashRecovery } from "../src/clash-recovery.mjs";

installClashExitHandlers();

const [command, ...options] = process.argv.slice(2);
if (!["status", "login", "login-auto", "status-stream", "wifi-authorization", "restore-recovery"].includes(command) || options.length > 0) {
  console.error("用法: bjut-network-api status|login|login-auto|wifi-authorization|restore-recovery");
  process.exitCode = 1;
} else {
  try {
    // A previous process may have been killed after pausing Clash. Recover on
    // every fresh entry, even when the portal is already online after restart.
    if (command !== 'restore-recovery') await restoreClashRecovery();
    process.stdout.write(`${JSON.stringify(command === "status-stream" ? await new LoginService().status(status => process.stdout.write(`${JSON.stringify(status)}\n`)) : await runNetworkApi(command))}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
