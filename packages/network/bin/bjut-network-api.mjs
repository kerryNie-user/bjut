#!/usr/bin/env node

import { LoginService } from "../src/login-service.mjs";
import { runNetworkApi } from "../src/api.mjs";

const [command, ...options] = process.argv.slice(2);
if (!["status", "login", "login-auto", "status-stream", "wifi-authorization"].includes(command) || options.length > 0) {
  console.error("用法: bjut-network-api status|login|login-auto|wifi-authorization");
  process.exitCode = 1;
} else {
  try {
    process.stdout.write(`${JSON.stringify(command === "status-stream" ? await new LoginService().status(status => process.stdout.write(`${JSON.stringify(status)}\n`)) : await runNetworkApi(command))}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
