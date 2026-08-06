# Configurable Local Domain Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve Grade Archive at `http://bjut.com` and let the settings page save another local hostname and restart the installed service to apply it.

**Architecture:** A root-owned, argument-validating helper owns the managed `/etc/hosts` block. macOS Apache listens only on `127.0.0.1:80` and proxies to the ordinary user service on port 4319. The Fastify process stores the desired hostname, invokes the helper through a narrowly scoped passwordless sudo rule, and restarts its user LaunchAgent only after the helper succeeds.

**Tech Stack:** TypeScript, Fastify, React, Zod, Vitest, macOS launchd, Apache httpd, POSIX shell.

---

### Task 1: Domain validation and service controller

**Files:**
- Create: `src/server/local-domain/domain.ts`
- Create: `src/server/local-domain/domain.test.ts`
- Create: `src/server/local-domain/service.ts`
- Create: `src/server/local-domain/service.test.ts`

- [ ] Write tests proving `normalizeLocalDomain()` accepts `bjut.com`, lowercases names, and rejects URLs, ports, IP addresses, empty labels, long labels, and labels beginning or ending with `-`.
- [ ] Run `pnpm vitest run src/server/local-domain/domain.test.ts` and verify failure because the module does not exist.
- [ ] Implement label-based hostname parsing without DNS/network calls and rerun the test to green.
- [ ] Write a failing controller test with injected `execFile` and scheduler, expecting `/usr/bin/sudo -n /Library/PrivilegedHelperTools/cn.local.grade-archive-domain apply bjut.com`, then delayed `launchctl kickstart -k gui/<uid>/cn.local.grade-archive`.
- [ ] Implement `LocalDomainService.applyAndRestart(domain)` so helper failures propagate and no restart is scheduled on failure.
- [ ] Run both tests and commit the server unit.

### Task 2: Settings API and local-origin guard

**Files:**
- Modify: `src/server/api/settings.ts`
- Modify: `src/server/api/settings.test.ts`
- Modify: `src/server/api/mutation-guard.ts`
- Modify: `src/server/api/grades.test.ts`
- Modify: `src/server/index.ts`

- [ ] Add failing API tests for default `localDomain: "bjut.com"`, `PATCH /api/settings/local-domain`, invalid domains, and `POST /api/settings/restart` with an injected controller.
- [ ] Add a failing mutation-guard test proving a same-origin request from `http://bjut.com` with host `bjut.com` is accepted while mismatched Origin/Host is rejected.
- [ ] Extend `registerSettingsRoutes` with typed `LocalDomainController`, persist `local_domain`, and return `202` only after `applyAndRestart` succeeds.
- [ ] Change the guard to accept the fixed loopback development origins or an HTTP Origin whose authority exactly matches the request Host.
- [ ] Wire the controller through `buildServer()` options and run focused server tests.

### Task 3: Privileged installer and port-80 proxy

**Files:**
- Create: `scripts/local-domain-helper.sh`
- Create: `scripts/install-local-domain.mjs`
- Create: `scripts/install-local-domain.test.mjs`
- Modify: `scripts/install-launch-agent.mjs`
- Modify: `scripts/install-launch-agent.test.mjs`
- Modify: `package.json`

- [ ] Write failing tests for the managed hosts transformation, generated Apache config, LaunchDaemon plist, sudoers entry, and installer command composition.
- [ ] Implement the root-owned helper with duplicate hostname validation and a marked `/etc/hosts` block.
- [ ] Generate Apache configuration with `Listen 127.0.0.1:80`, `ProxyPreserveHost On`, and proxy target `127.0.0.1:4319`; generate a system LaunchDaemon and user-specific sudoers rule.
- [ ] Implement the one-time AppleScript administrator prompt, install root-owned artifacts, validate them with `httpd -t` and `visudo -c`, bootstrap the daemon, and apply `bjut.com`.
- [ ] Invoke local-domain installation from the existing grade agent installer and expose `pnpm install-domain` for recovery.
- [ ] Run script tests and validate the generated Apache config using `/usr/sbin/httpd -t -f <temporary-config>`.

### Task 4: Settings-page controls

**Files:**
- Modify: `src/client/api.ts`
- Modify: `src/client/pages/SettingsPage.tsx`
- Modify: `src/client/pages/SettingsPage.test.tsx`
- Modify: `src/client/settings.css`

- [ ] Add failing UI tests that the domain is loaded, saved after debounce, invalid input errors remain visible as a toast, and “重启服务” calls the restart endpoint.
- [ ] Extend the Zod DTO and API functions for `localDomain`, `saveLocalDomain()`, and `restartService()`.
- [ ] Add a compact “本地访问” settings section with a hostname input, effective URL, and restart button using the existing toast/busy patterns.
- [ ] After a successful restart request, probe `http://<domain>/api/health` in `no-cors` mode and navigate only when reachable; time out with an explicit error.
- [ ] Run the settings-page tests.

### Task 5: Installation and end-to-end verification

**Files:**
- Modify: `README.md`
- Modify: `apps/grade-archive/README.md`
- Modify: `apps/grade-archive/docs/superpowers/specs/2026-08-05-local-domain-design.md`

- [ ] Update the design document to record the smaller root-owned command helper and system Apache proxy instead of a custom privileged socket daemon.
- [ ] Document `http://bjut.com`, the fallback URL, installation, restart, and uninstall/recovery behavior.
- [ ] Run `pnpm check` and require all type checks, tests, and builds to pass.
- [ ] Run `pnpm agents:install`, complete the one-time administrator authorization, and verify launchd jobs, `/etc/hosts`, port 80, `curl http://bjut.com/api/health`, and the rendered settings page.
- [ ] Commit implementation and documentation together after real-system verification.
