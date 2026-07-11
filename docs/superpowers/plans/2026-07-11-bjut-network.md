# BJUT Network Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Keychain-backed macOS CLI that automatically detects and authenticates BJUT campus and dormitory networks.

**Architecture:** Dependency-free Node.js modules handle discovery, protocol adapters, retry, CLI orchestration, and LaunchAgent installation. A compiled Swift Security.framework helper stores one JSON credential secret without exposing it through process arguments.

**Tech Stack:** Node.js 22+, Swift 6/Security.framework, macOS launchd, Node built-in test runner, local HTTP fixtures.

---

### Task 1: Protocol Utilities and Discovery

**Files:**
- Create: `package.json`
- Create: `src/protocol.mjs`
- Create: `src/discovery.mjs`
- Test: `test/protocol.test.mjs`
- Test: `test/discovery.test.mjs`

- [ ] Write tests for JSONP parsing, safe URL construction, 204 detection,
  campus redirect classification, dormitory `a79.htm` classification, and
  intercepted HTML classification.
- [ ] Run `node --test test/protocol.test.mjs test/discovery.test.mjs` and
  verify missing-module failures.
- [ ] Implement `parseJsonp`, `fetchText`, `probeNetwork`, and
  `classifyPortal` with injected fetch, five-second timeouts, and no credential
  URL logging.
- [ ] Run targeted tests and commit with `feat: discover BJUT portal environments`.

### Task 2: Keychain Helper and Credential Store

**Files:**
- Create: `native/keychain-helper.swift`
- Create: `src/credentials.mjs`
- Test: `test/credentials.test.mjs`

- [ ] Write tests using a fake helper process for missing, valid, malformed,
  stored, and deleted credentials plus native-dialog cancellation.
- [ ] Run the tests and verify missing-module failures.
- [ ] Implement Swift `get`, `set`, `delete`, and `validate` commands using
  Security.framework; Node sends credential JSON through stdin and prompts via
  static `osascript` dialogs.
- [ ] Compile a universal helper when possible, run `validate`, run credential
  tests, and commit with `feat: store credentials in macOS Keychain`.

### Task 3: Campus and Dormitory Adapters

**Files:**
- Create: `src/campus.mjs`
- Create: `src/dorm.mjs`
- Create: `test/fixtures/portal-fixtures.mjs`
- Test: `test/campus.test.mjs`
- Test: `test/dorm.test.mjs`

- [ ] Write local fixture tests that assert campus `/drcom/login` fields and
  dormitory landing/config/login flow, including runtime IP, port, suffix,
  login method, JSONP success, and suffix de-duplication.
- [ ] Run the tests and verify missing-module failures.
- [ ] Implement `login`, `status`, and `logout` per adapter without logging
  request URLs containing credentials.
- [ ] Run adapter and full tests, then commit with `feat: authenticate campus and dorm portals`.

### Task 4: CLI, Retry, and Finder Launcher

**Files:**
- Create: `src/cli.mjs`
- Create: `src/main.mjs`
- Create: `bin/bjut-network.mjs`
- Create: `bjut-network.command`
- Test: `test/main.test.mjs`
- Test: `test/retry.test.mjs`

- [ ] Write tests for command parsing, setup-on-first-login, noninteractive
  missing credentials, already-online exit, adapter routing, three bounded
  transient retries, and no retry after credential rejection.
- [ ] Run tests and verify failures.
- [ ] Implement commands `setup`, `login`, `status`, `logout`, and `test`, plus
  redacted Chinese output and the Finder launcher.
- [ ] Run full tests and commit with `feat: add automatic login CLI`.

### Task 5: LaunchAgent, Documentation, and Delivery

**Files:**
- Create: `src/agent.mjs`
- Create: `test/agent.test.mjs`
- Create: `README.md`
- Create: `LICENSE`
- Modify: `src/main.mjs`

- [ ] Write tests for XML escaping, runtime copy layout, plist paths,
  60-second interval, install commands, and uninstall commands.
- [ ] Run tests and verify failures.
- [ ] Implement `install-agent` and `uninstall-agent`, write documentation and
  safe operational guidance, and add package content allowlisting.
- [ ] Run `npm test`, native helper `validate`, CLI help, a non-mutating `test`
  command, and `npm pack --dry-run`.
- [ ] Commit with `docs: add automatic login deployment workflow` and copy the
  verified clean project to `outputs/bjut-network/`.
