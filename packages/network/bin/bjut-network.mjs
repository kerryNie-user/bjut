#!/usr/bin/env node

import { main } from "../src/main.mjs";
import { createLogger, errorSummary } from "../src/log.mjs";

const logger = createLogger();

try {
  process.exitCode = await main(process.argv.slice(2), { io: logger });
} catch (error) {
  logger.error("网络命令异常", {
    reason: errorSummary(error),
    stack: process.env.BJUT_NETWORK_DEBUG === "1" ? error?.stack : undefined,
  });
  process.exitCode = 1;
}
