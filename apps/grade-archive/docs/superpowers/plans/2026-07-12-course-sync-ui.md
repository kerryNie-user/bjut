# Course Sync UI Simplification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move manual synchronization into course history and remove user-facing source and sync-history surfaces.

**Architecture:** `CoursesPage` owns the existing `startSync` mutation and reloads its course query after success. Routing and navigation remove `SyncPage`, while backend schemas and persistence remain unchanged.

**Tech Stack:** React 19, React Router, TypeScript, Zod, Vitest, Testing Library, CSS.

---

### Task 1: Add Course Sync Behavior Tests

**Files:**
- Create: `src/client/pages/CoursesPage.test.tsx`

- [ ] Write a fetch-backed component test that loads one JWGL course, confirms “来源” and `jwgl` are absent, clicks “立即同步”, returns a successful `SyncRunDto`, and expects “已同步 1 门课程”.
- [ ] Write a second test returning `{ code: "REMOTE_REQUEST_FAILED", message: "无法访问教务系统" }` from `/api/sync` and require an alert with the exact message.
- [ ] Run `PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/client/pages/CoursesPage.test.tsx` and verify both tests fail because the button and behavior do not exist.

### Task 2: Implement Course Sync And Remove Source Column

**Files:**
- Modify: `src/client/pages/CoursesPage.tsx`
- Modify: `src/client/styles.css`

- [ ] Import `RefreshCw` and `startSync`; add `syncing` and `syncMessage` state.
- [ ] Implement `synchronize()` to clear prior messages, call `startSync`, reload courses on success, surface the fetched count, preserve errors, and always reset loading state.
- [ ] Add the icon button to the toolbar, remove the source header and cell, and disable inclusion controls during synchronization.
- [ ] Run the focused tests and verify they pass.

### Task 3: Remove Sync History Navigation And Page

**Files:**
- Modify: `src/client/App.tsx`
- Modify: `src/client/components/AppShell.tsx`
- Modify: `src/client/App.test.tsx`
- Modify: `src/client/api.ts`
- Delete: `src/client/pages/SyncPage.tsx`
- Delete: `src/client/pages/SyncPage.test.tsx`

- [ ] Add an application-shell assertion that no “同步记录” link exists and verify it fails.
- [ ] Remove the navigation item, title, route, `getSyncRuns`, and exported sync-run type; retain `startSync` and its private response schema.
- [ ] Add a wildcard route using `<Navigate to="/courses" replace />` so `/sync` cannot render a blank page.
- [ ] Delete the unused page and test, then remove sync-only CSS selectors.
- [ ] Run `PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/client/App.test.tsx src/client/pages/CoursesPage.test.tsx`.

### Task 4: Verify, Deploy, And Inspect

**Files:**
- Runtime deployment: `~/Library/Application Support/GradeArchive/app`

- [ ] Run `PATH=/opt/homebrew/bin:$PATH pnpm check` and `/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs`.
- [ ] Commit the UI change with `git commit -m "feat: move sync action into course history"`.
- [ ] Deploy with `PATH=/opt/homebrew/bin:$PATH pnpm install-agent` and verify `/api/health`.
- [ ] Use the Browser plugin to confirm the source column and sync navigation are absent, `/sync` redirects, manual synchronization succeeds, and desktop/mobile layouts have no overlap or console errors.
