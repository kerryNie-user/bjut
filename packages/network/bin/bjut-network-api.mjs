#!/usr/bin/env node

import { runNetworkApi } from "../src/api.mjs";

const [command, ...options] = process.argv.slice(2);
if ((command !== "status" && command !== "login") || options.length > 0) {
  console.error("用法: bjut-network-api status|login");
  process.exitCode = 1;
} else {
  try {
    process.stdout.write(`${JSON.stringify(await runNetworkApi(command))}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
