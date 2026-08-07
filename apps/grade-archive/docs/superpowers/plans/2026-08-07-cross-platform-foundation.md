# Cross-Platform Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the grade-history core start through platform-neutral paths and scripts while unsupported OS integrations fail explicitly.

**Architecture:** Pure path helpers receive platform, home and environment inputs. A service factory selects the existing macOS implementations or narrow unsupported implementations, and `buildServer()` receives an injectable platform for API tests. Node scripts replace shell-specific build and startup syntax.

**Tech Stack:** TypeScript, Fastify, Node.js ESM, Vitest, Node test runner.

---

### Task 1: Platform data paths

**Files:**
- Create: `src/server/platform/paths.ts`
- Create: `src/server/platform/paths.test.ts`
- Modify: `src/server/db/database.ts`
- Modify: `src/server/network/network-service.ts`

- [x] Write failing tests for macOS Application Support, Windows `LOCALAPPDATA`, Linux `XDG_DATA_HOME`, and their documented fallbacks.
- [x] Run the focused test and verify the missing module failure.
- [x] Implement pure `userDataDirectory()` and use it for the database and installed network API paths.
- [x] Run the focused tests and typecheck.

### Task 2: Platform service selection

**Files:**
- Create: `src/server/platform/services.ts`
- Create: `src/server/platform/services.test.ts`
- Modify: `src/domain/errors.ts`
- Modify: `src/server/api/error-handler.ts`
- Modify: `src/server/index.ts`
- Modify: `src/server/api/grades.test.ts`

- [x] Write failing unit tests that non-macOS credentials report absent and reject secret access, network status reports unknown, and network login/domain restart reject with `PLATFORM_UNSUPPORTED`.
- [x] Write a failing API test with `platform: "win32"` proving dashboard/settings reads work and unsupported mutations return 501.
- [x] Implement the unsupported services and the platform factory without changing macOS classes.
- [x] Wire `buildServer()` through the factory and map `PLATFORM_UNSUPPORTED` to 501.
- [x] Run focused tests and typecheck.

### Task 3: Platform-neutral build and startup

**Files:**
- Create: `scripts/build-server.mjs`
- Create: `scripts/start-server.mjs`
- Create: `scripts/platform-scripts.test.mjs`
- Modify: `package.json`
- Modify: `playwright.config.ts`

- [x] Write failing Node tests for server-output cleanup and child environment construction.
- [x] Implement the minimal exported helpers and CLI entry points.
- [x] Replace `rm -rf` and line-prefixed environment assignment in package and Playwright commands.
- [x] Run script tests and a production build.

### Task 4: Verification

**Files:**
- Modify: `README.md`
- Modify: `apps/grade-archive/README.md`

- [x] Document the exact supported core and unsupported OS integrations.
- [x] Run `pnpm check`, `git diff --check`, and focused simulated-platform tests.
- [x] Confirm the installed macOS service and `http://bjut.com/api/health` still respond without reinstalling unchanged platform components.
- [x] Review the final diff for plaintext credential fallbacks or swallowed errors and commit the result.
