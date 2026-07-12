# BJUT Local Web Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a localhost-only web interface that securely stores BJUT credentials in macOS Keychain and performs campus or dormitory login with one button.

**Architecture:** A dependency-free Node HTTP server binds only to `127.0.0.1`, serves an inline frontend, and exposes token-protected JSON endpoints. Existing discovery and protocol adapters remain the only code that contacts BJUT portals; the browser never contacts private network endpoints or receives stored credentials.

**Tech Stack:** Node.js 22 built-ins, macOS Security.framework helper, HTML/CSS/JavaScript, Node built-in test runner.

---

### Task 1: Login Application Service

- [x] Add tests and implement sanitized status, credential storage, and adapter routing.

### Task 2: Loopback HTTP API

- [x] Add tests and implement token-protected JSON APIs, loopback binding, body limits, and security headers.

### Task 3: Local Web Interface

- [x] Add tests and implement first-run credential setup plus one-click login states.

### Task 4: CLI and Double-Click Launcher

- [x] Add the `web` command, automatic browser opening, Finder launcher, package entries, and documentation.

### Task 5: Delivery Verification

- [ ] Run the complete automated and native helper verification suite.
- [ ] Copy the verified project to `outputs/bjut-network/` and compare source and delivery files.
