import assert from "node:assert/strict";
import test from "node:test";

import { createHiddenLauncher, createStartupCommand, createStopCommand } from "./windows/install-windows-service.mjs";

test("Windows startup command serves the local production site and restarts it", () => {
  const command = createStartupCommand(
    "C:\\Users\\student\\Desktop\\bjut\\apps\\grade-archive",
    "C:\\Users\\student\\AppData\\Local\\GradeArchive",
  );

  assert.match(command, /GRADE_ARCHIVE_SERVE_STATIC=1/);
  assert.match(command, /GRADE_ARCHIVE_PORT=80/);
  assert.match(command, /GRADE_ARCHIVE_PROJECT_ROOT=.*apps\\grade-archive/);
  assert.match(command, /cd \/d "C:\\Users\\student\\Desktop\\bjut\\apps\\grade-archive"/);
  assert.match(command, /backend\\target\\release\\bjut-server\.exe/);
  assert.doesNotMatch(command, /node\.exe|dist-server|NODE_EXTRA_CA_CERTS/i);
  assert.match(command, /:restart/);
  assert.match(command, /goto restart/);
  assert.doesNotMatch(command, /password|secret|cookie/i);
});

test("Run-key fallback uses a windowless launcher", () => {
  const launcher = createHiddenLauncher("C:\\Users\\student\\AppData\\Local\\GradeArchive\\start-grade-archive.cmd");

  assert.match(launcher, /WScript\.Shell/);
  assert.match(launcher, /cmd\.exe \/d \/c/);
  assert.match(launcher, /, 0, False/);
  const stop = createStopCommand("C:\\Users\\student's\\start-grade-archive.cmd");
  assert.match(stop, /Get-CimInstance Win32_Process/);
  assert.match(stop, /taskkill\.exe \/PID/);
  assert.match(stop, /student''s/);
});
