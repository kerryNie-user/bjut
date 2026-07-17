# Local Grade Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local-only grade history web application that imports the existing Numbers data, calculates confirmed weighted grades, stores credentials in macOS Keychain, and synchronizes with BJUT's Zhengfang system without hiding failures.

**Architecture:** One Fastify process serves a Vite-built React client and typed local APIs on `127.0.0.1`. SQLite stores normalized rows, domain functions calculate summaries, Keychain stores the password, and a strict Zhengfang adapter feeds a transactional sync service. JSON is limited to HTTP and backup boundaries.

**Tech Stack:** Node.js 24+, TypeScript, React 19, Vite, Fastify, `node:sqlite`, Zod, Cheerio, SheetJS, Recharts, Lucide React, Vitest, Testing Library, Playwright.

---

## File Map

- `package.json`: scripts and dependencies for one local application.
- `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `vitest.config.ts`: strict TypeScript, client build, server build, and tests.
- `src/domain/course.ts`: typed course entities and inclusion states.
- `src/domain/grade-summary.ts`: pure weighted-grade and semester summary calculations.
- `src/domain/errors.ts`: explicit typed application errors.
- `src/server/db/database.ts`: database location, connection, and schema migration.
- `src/server/db/course-repository.ts`: normalized course queries and transactional upserts.
- `src/server/db/sync-repository.ts`: sync-run persistence.
- `src/server/import/numbers-seed.ts`: typed initial rows extracted from the Numbers file.
- `src/server/import/tabular-import.ts`: strict Excel/CSV boundary parsing.
- `src/server/credentials/keychain.ts`: macOS Keychain reads, writes, and deletes.
- `src/server/jwgl/parser.ts`: strict login-form and grade-table parsing.
- `src/server/jwgl/client.ts`: cookie-aware Zhengfang HTTP requests.
- `src/server/sync/sync-service.ts`: transactional sync orchestration.
- `src/server/sync/scheduler.ts`: calculates the next local run and triggers stale-data catch-up.
- `src/server/api/*.ts`: compact typed local API routes.
- `src/server/index.ts`: local-only server composition and static client serving.
- `src/client/api.ts`: typed HTTP boundary and explicit non-2xx errors.
- `src/client/App.tsx`: application shell and routing.
- `src/client/pages/*.tsx`: dashboard, course history, sync log, and settings.
- `src/client/components/*.tsx`: focused KPI, chart, table, and status components.
- `src/client/styles.css`: responsive operational UI styles.
- `scripts/install-launch-agent.mjs`: installs the local `launchd` job.
- `tests/fixtures/*.html`: sanitized Zhengfang parser fixtures.
- `tests/e2e/grade-archive.spec.ts`: browser workflow verification.

## Task 1: Scaffold Strict TypeScript Application

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `tsconfig.server.json`
- Create: `vite.config.ts`
- Create: `vitest.config.ts`
- Create: `index.html`
- Create: `src/client/main.tsx`
- Create: `src/client/App.tsx`
- Create: `src/server/index.ts`

- [ ] **Step 1: Create scripts and dependencies**

```json
{
  "name": "local-grade-archive",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "concurrently -k \"pnpm dev:server\" \"pnpm dev:client\"",
    "dev:server": "tsx watch src/server/index.ts",
    "dev:client": "vite",
    "build": "vite build && tsup src/server/index.ts --format esm --out-dir dist-server --clean",
    "start": "node dist-server/index.js",
    "typecheck": "tsc --noEmit && tsc -p tsconfig.server.json --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "playwright test",
    "check": "pnpm typecheck && pnpm test && pnpm build"
  },
  "dependencies": {
    "@fastify/multipart": "^9.0.0",
    "@fastify/static": "^8.0.0",
    "cheerio": "^1.1.0",
    "fastify": "^5.0.0",
    "lucide-react": "^0.525.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0",
    "recharts": "^3.0.0",
    "xlsx": "^0.18.5",
    "zod": "^4.0.0"
  },
  "devDependencies": {
    "@playwright/test": "^1.55.0",
    "@testing-library/jest-dom": "^6.0.0",
    "@testing-library/react": "^16.0.0",
    "@types/node": "^24.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "concurrently": "^9.0.0",
    "jsdom": "^26.0.0",
    "msw": "^2.0.0",
    "tsup": "^8.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.8.0",
    "vite": "^7.0.0",
    "vitest": "^3.0.0"
  }
}
```

- [ ] **Step 2: Enable strict compiler rules**

Set `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `useUnknownInCatchVariables`, and `noImplicitOverride` to `true`. Include only `src/client` in the browser config and only `src/server`, `src/domain`, and tests in the server config.

- [ ] **Step 3: Add minimal client and local server entry points**

```ts
// src/server/index.ts
import Fastify from "fastify";

export function buildServer() {
  const app = Fastify({ logger: true });
  app.get("/api/health", async () => ({ status: "ok" as const }));
  return app;
}
```

- [ ] **Step 4: Verify the scaffold**

Run: `pnpm install && pnpm typecheck && pnpm build`  
Expected: dependencies install, both TypeScript projects pass, and `dist/` plus `dist-server/` are created.

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml tsconfig*.json vite.config.ts vitest.config.ts index.html src
git commit -m "chore: scaffold local grade archive"
```

## Task 2: Implement Typed Grade Domain

**Files:**
- Create: `src/domain/course.ts`
- Create: `src/domain/errors.ts`
- Create: `src/domain/grade-summary.ts`
- Test: `src/domain/grade-summary.test.ts`

- [ ] **Step 1: Write failing weighted-summary tests**

```ts
it("calculates only confirmed included courses", () => {
  const summary = calculateGradeSummary([
    course("A", 90, 3, "included"),
    course("B", 100, 2, "excluded"),
    course("C", 80, 1, "pending"),
    course("D", null, 2, "included"),
  ]);
  expect(summary).toEqual({ weightedAverage: 90, includedCredits: 3, weightedPoints: 270, pendingCount: 1 });
});

it("throws when an included course has an invalid credit value", () => {
  expect(() => calculateGradeSummary([course("A", 90, 0, "included")]))
    .toThrowError(InvalidCourseError);
});
```

- [ ] **Step 2: Run the test and confirm failure**

Run: `pnpm vitest run src/domain/grade-summary.test.ts`  
Expected: FAIL because domain types and `calculateGradeSummary` do not exist.

- [ ] **Step 3: Implement explicit entities and calculation**

```ts
export type InclusionStatus = "included" | "excluded" | "pending";
export type InclusionSource = "numbers_import" | "manual" | "rule";

export interface GradeSummary {
  readonly weightedAverage: number | null;
  readonly includedCredits: number;
  readonly weightedPoints: number;
  readonly pendingCount: number;
}

export interface Course {
  readonly id: string;
  readonly externalId: string | null;
  readonly courseCode: string | null;
  readonly name: string;
  readonly termCode: string;
  readonly termName: string;
  readonly scoreNumeric: number | null;
  readonly scoreText: string | null;
  readonly credits: number;
  readonly category: string | null;
  readonly inclusionStatus: InclusionStatus;
  readonly inclusionSource: InclusionSource;
  readonly source: "numbers" | "excel" | "csv" | "jwgl";
}

export function calculateGradeSummary(courses: readonly Course[]): GradeSummary {
  let includedCredits = 0;
  let weightedPoints = 0;
  let pendingCount = 0;
  for (const course of courses) {
    if (course.credits <= 0) throw new InvalidCourseError(course.id, "credits must be positive");
    if (course.inclusionStatus === "pending") pendingCount += 1;
    if (course.inclusionStatus !== "included" || course.scoreNumeric === null) continue;
    includedCredits += course.credits;
    weightedPoints += course.scoreNumeric * course.credits;
  }
  return {
    weightedAverage: includedCredits === 0 ? null : weightedPoints / includedCredits,
    includedCredits,
    weightedPoints,
    pendingCount,
  };
}
```

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run src/domain/grade-summary.test.ts && pnpm typecheck`  
Expected: PASS with no `any` or nullable-field errors.

- [ ] **Step 5: Commit**

```bash
git add src/domain
git commit -m "feat: add typed grade calculations"
```

## Task 3: Add Normalized SQLite Persistence

**Files:**
- Create: `src/server/db/database.ts`
- Create: `src/server/db/course-repository.ts`
- Create: `src/server/db/sync-repository.ts`
- Test: `src/server/db/course-repository.test.ts`

- [ ] **Step 1: Write failing repository tests**

```ts
it("upserts the same external course without duplicating it", () => {
  const db = openTestDatabase();
  const repository = new CourseRepository(db);
  repository.upsertMany([jwglCourse({ externalId: "42", scoreNumeric: 90 })]);
  repository.upsertMany([jwglCourse({ externalId: "42", scoreNumeric: 95 })]);
  expect(repository.list()).toHaveLength(1);
  expect(repository.list()[0]?.scoreNumeric).toBe(95);
});

it("rolls back the complete batch on a constraint error", () => {
  const repository = new CourseRepository(openTestDatabase());
  expect(() => repository.upsertMany([validCourse(), invalidCourseWithEmptyName()])).toThrow();
  expect(repository.list()).toEqual([]);
});
```

- [ ] **Step 2: Verify the repository tests fail**

Run: `pnpm vitest run src/server/db/course-repository.test.ts`  
Expected: FAIL because schema and repository are missing.

- [ ] **Step 3: Create normalized tables**

Create `courses`, `rank_snapshots`, `sync_runs`, and `settings` with scalar columns and checks for positive credits and valid inclusion states. Do not add JSON columns. Add unique indexes for non-null `external_id` and `dedupe_key`.

- [ ] **Step 4: Implement transaction-scoped upsert and typed row mapping**

Use `DatabaseSync` prepared statements. Map each row explicitly to `Course`; throw `DataIntegrityError` for a missing required value instead of coercing it to an empty string.

- [ ] **Step 5: Run repository tests**

Run: `pnpm vitest run src/server/db/course-repository.test.ts && pnpm typecheck`  
Expected: PASS; a failed batch leaves zero rows.

- [ ] **Step 6: Commit**

```bash
git add src/server/db
git commit -m "feat: persist normalized grade history"
```

## Task 4: Migrate Existing Numbers Data

**Files:**
- Create: `src/server/import/numbers-seed.ts`
- Create: `src/server/import/seed-database.ts`
- Test: `src/server/import/seed-database.test.ts`

- [ ] **Step 1: Write the baseline reconciliation test**

```ts
it("matches the existing Numbers workbook totals", () => {
  const repository = seededRepository();
  const summary = calculateGradeSummary(repository.list());
  expect(summary.includedCredits).toBe(88.5);
  expect(summary.weightedPoints).toBe(8085.5);
  expect(summary.weightedAverage).toBeCloseTo(91.361581920904, 12);
  expect(calculateSemesterSummaries(repository.list())).toMatchObject([
    { termName: "大一上", weightedAverage: 92.0625 },
    { termName: "大一下", weightedAverage: 92.1666666666667 },
    { termName: "大二上", weightedAverage: 93.047619047619 },
    { termName: "大二下", weightedAverage: 86.8787878787879 },
  ]);
});
```

- [ ] **Step 2: Verify the reconciliation test fails**

Run: `pnpm vitest run src/server/import/seed-database.test.ts`  
Expected: FAIL because the Numbers seed is absent.

- [ ] **Step 3: Add typed seed rows**

Transcribe every course from the six Numbers term tables into `readonly SeedCourse[]`. Preserve existing included/excluded values. Set the five 大三下 rows to `pending` because that table has no inclusion column. Add rank snapshots only for completed terms.

- [ ] **Step 4: Seed only an empty database**

```ts
export function seedNumbersData(repository: CourseRepository): boolean {
  if (repository.count() !== 0) return false;
  repository.upsertMany(numbersCourses.map(toCourse));
  return true;
}
```

- [ ] **Step 5: Run reconciliation tests**

Run: `pnpm vitest run src/server/import/seed-database.test.ts`  
Expected: PASS with credits `88.5`, points `8085.5`, and average `91.361581920904`.

- [ ] **Step 6: Commit**

```bash
git add src/server/import src/domain/grade-summary.ts
git commit -m "feat: migrate existing Numbers grades"
```

## Task 5: Expose Read APIs and Explicit Errors

**Files:**
- Create: `src/server/api/error-handler.ts`
- Create: `src/server/api/grades.ts`
- Create: `src/server/api/export.ts`
- Test: `src/server/api/grades.test.ts`

- [ ] **Step 1: Write API tests**

```ts
it("returns a typed dashboard summary", async () => {
  const response = await buildTestServer().inject({ method: "GET", url: "/api/dashboard" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ weightedAverage: 91.361581920904, includedCredits: 88.5 });
});

it("does not convert repository errors into empty success responses", async () => {
  const response = await buildBrokenRepositoryServer().inject({ method: "GET", url: "/api/courses" });
  expect(response.statusCode).toBe(500);
  expect(response.json()).toMatchObject({ code: "INTERNAL_ERROR" });
});

it("rejects a mutating request from a non-local origin", async () => {
  const response = await buildTestServer().inject({
    method: "PATCH",
    url: "/api/courses/course-1/inclusion",
    headers: { origin: "https://example.com" },
    payload: { inclusionStatus: "excluded" },
  });
  expect(response.statusCode).toBe(403);
});
```

- [ ] **Step 2: Verify tests fail**

Run: `pnpm vitest run src/server/api/grades.test.ts`  
Expected: FAIL because routes are not registered.

- [ ] **Step 3: Implement routes and error mapping**

Return compact HTTP DTOs. Add a local mutation guard that accepts only the application's own origin plus a per-session CSRF token, and add the manual inclusion override route. Catch typed `AppError` only in Fastify's error handler, preserve the original cause for server logs, redact secrets, and return non-2xx statuses. Unexpected errors return `500`; no handler may return `[]` after a repository failure.

- [ ] **Step 4: Add CSV and JSON backup exports**

CSV exports normalized course columns. JSON backup is the only complete JSON persistence format and excludes credentials and cookies.

- [ ] **Step 5: Run API tests**

Run: `pnpm vitest run src/server/api/grades.test.ts && pnpm typecheck`  
Expected: PASS, including the explicit `500` failure case.

- [ ] **Step 6: Commit**

```bash
git add src/server/api src/server/index.ts
git commit -m "feat: expose grade history APIs"
```

## Task 6: Add Keychain Credentials and Settings

**Files:**
- Create: `src/server/credentials/keychain.ts`
- Create: `src/server/api/settings.ts`
- Test: `src/server/credentials/keychain.test.ts`
- Test: `src/server/api/settings.test.ts`

- [ ] **Step 1: Write command-boundary tests**

```ts
it("stores and reads the password through security without logging it", async () => {
  const runner = fakeSecurityRunner();
  const store = new KeychainCredentialStore(runner, "cn.local.grade-archive");
  await store.save({ username: "student", password: "secret" });
  expect(runner.calls[0]?.args).toContain("-w");
  expect(await store.hasCredentials()).toBe(true);
});

it("propagates keychain failures", async () => {
  const store = new KeychainCredentialStore(failingSecurityRunner(), "cn.local.grade-archive");
  await expect(store.save({ username: "student", password: "secret" })).rejects.toBeInstanceOf(CredentialStoreError);
});
```

- [ ] **Step 2: Verify tests fail**

Run: `pnpm vitest run src/server/credentials/keychain.test.ts src/server/api/settings.test.ts`  
Expected: FAIL because the credential store is missing.

- [ ] **Step 3: Implement Keychain access with `execFile`**

Use `security add-generic-password`, `find-generic-password`, and `delete-generic-password`. Pass arguments as an array; never construct a shell command. API responses expose only username and `hasPassword`.

- [ ] **Step 4: Run credential tests**

Run: `pnpm vitest run src/server/credentials/keychain.test.ts src/server/api/settings.test.ts`  
Expected: PASS; failure paths reject and never report success.

- [ ] **Step 5: Commit**

```bash
git add src/server/credentials src/server/api/settings.ts
git commit -m "feat: store sync credentials in keychain"
```

## Task 7: Import Excel and CSV at a Strict Boundary

**Files:**
- Create: `src/server/import/tabular-import.ts`
- Create: `src/server/api/import.ts`
- Test: `src/server/import/tabular-import.test.ts`

- [ ] **Step 1: Write strict parser tests**

```ts
it("parses named columns into typed courses", () => {
  expect(parseTabularRows([{ 学期: "2025-2026-1", 课程: "操作系统", 成绩: 90, 学分: 3 }]))
    .toMatchObject([{ name: "操作系统", scoreNumeric: 90, credits: 3, inclusionStatus: "pending" }]);
});

it("reports the exact row when a required value is missing", () => {
  expect(() => parseTabularRows([{ 学期: "2025-2026-1", 课程: "操作系统", 成绩: 90 }]))
    .toThrowError(/第 2 行.*学分/);
});
```

- [ ] **Step 2: Verify tests fail**

Run: `pnpm vitest run src/server/import/tabular-import.test.ts`  
Expected: FAIL because the parser is absent.

- [ ] **Step 3: Implement boundary validation**

Parse CSV or the first Excel worksheet, validate each row with Zod, convert immediately to `CourseInput`, and write the entire import in one transaction. Unmatched courses use `pending`; matched Numbers courses retain their inclusion state.

- [ ] **Step 4: Run import tests**

Run: `pnpm vitest run src/server/import/tabular-import.test.ts`  
Expected: PASS for valid rows, exact-row failures, and batch rollback.

- [ ] **Step 5: Commit**

```bash
git add src/server/import/tabular-import.ts src/server/api/import.ts
git commit -m "feat: import grade spreadsheets"
```

## Task 8: Implement Strict Zhengfang Parsing and Sync

**Files:**
- Create: `tests/fixtures/jwgl-login.html`
- Create: `tests/fixtures/jwgl-grades.html`
- Create: `tests/fixtures/jwgl-login-failed.html`
- Create: `src/server/jwgl/parser.ts`
- Create: `src/server/jwgl/client.ts`
- Create: `src/server/sync/sync-service.ts`
- Create: `src/server/api/sync.ts`
- Test: `src/server/jwgl/parser.test.ts`
- Test: `src/server/sync/sync-service.test.ts`

- [ ] **Step 1: Write strict fixture parser tests**

```ts
it("parses a grade table into typed external records", () => {
  expect(parseGradePage(readFixture("jwgl-grades.html"))).toEqual([
    { externalId: "20250142", courseCode: "CS301", name: "操作系统", termCode: "2025-2026-1", scoreNumeric: 90, scoreText: "90", credits: 3, category: "专业必修" },
  ]);
});

it("throws PARSER_CHANGED when required headers disappear", () => {
  expect(() => parseGradePage("<html><table></table></html>"))
    .toThrowError(expect.objectContaining({ code: "PARSER_CHANGED" }));
});
```

- [ ] **Step 2: Verify parser tests fail**

Run: `pnpm vitest run src/server/jwgl/parser.test.ts`  
Expected: FAIL because parser and error codes are missing.

- [ ] **Step 3: Implement form discovery and grade parsing**

Parse the login form action, hidden inputs, and known username/password field names. Require a recognized grade header set and at least one structurally valid row unless the page contains an explicit no-data marker. Do not interpret a missing table as an empty result.

- [ ] **Step 4: Write failing sync transaction tests**

```ts
it("records failure and preserves courses when parsing fails", async () => {
  const context = syncContext({ adapter: adapterThatThrows("PARSER_CHANGED") });
  await expect(context.sync.run()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
  expect(context.courses.list()).toEqual(context.before);
  expect(context.syncRuns.latest()?.status).toBe("failed");
});
```

- [ ] **Step 5: Implement cookie-aware client and sync orchestration**

Keep cookies in a per-run in-memory jar. Read credentials immediately before login, normalize records, upsert them in one transaction, and record success only after commit. Redact password, cookies, and response bodies from logs.

- [ ] **Step 6: Run sync tests**

Run: `pnpm vitest run src/server/jwgl/parser.test.ts src/server/sync/sync-service.test.ts`  
Expected: PASS for success, bad credentials, parser changes, and transaction rollback.

- [ ] **Step 7: Commit**

```bash
git add tests/fixtures src/server/jwgl src/server/sync src/server/api/sync.ts
git commit -m "feat: synchronize Zhengfang grades"
```

## Task 9: Build the Dashboard and Course History

**Files:**
- Create: `src/client/api.ts`
- Create: `src/client/components/AppShell.tsx`
- Create: `src/client/components/Metric.tsx`
- Create: `src/client/components/GradeTrend.tsx`
- Create: `src/client/pages/DashboardPage.tsx`
- Create: `src/client/pages/CoursesPage.tsx`
- Modify: `src/client/App.tsx`
- Modify: `src/client/styles.css`
- Test: `src/client/pages/DashboardPage.test.tsx`

- [ ] **Step 1: Write the dashboard failure-state test**

```tsx
it("shows an explicit load error instead of empty metrics", async () => {
  server.use(http.get("/api/dashboard", () => HttpResponse.json({ code: "INTERNAL_ERROR", message: "数据库读取失败" }, { status: 500 })));
  render(<DashboardPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("数据库读取失败");
  expect(screen.queryByText("0.00")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Verify the UI test fails**

Run: `pnpm vitest run src/client/pages/DashboardPage.test.tsx`  
Expected: FAIL because the page is absent.

- [ ] **Step 3: Implement typed API calls and dashboard**

`fetchApi` parses JSON only at the HTTP boundary, validates response shape, and throws `ApiError` on non-2xx. Build the approved quiet dashboard with four metrics, Recharts term trend, term summaries, recent courses, pending-course warning, and sync state.

- [ ] **Step 4: Implement course history**

Add term filter, search, semantic numeric alignment, inclusion-state badges, and a manual include/exclude control. Keep table dimensions stable and do not place cards inside cards.

- [ ] **Step 5: Run UI tests and typecheck**

Run: `pnpm vitest run src/client/pages/DashboardPage.test.tsx && pnpm typecheck`  
Expected: PASS; load errors remain visible and no fake zero values render.

- [ ] **Step 6: Commit**

```bash
git add src/client
git commit -m "feat: add grade dashboard and history"
```

## Task 10: Build Sync and Settings Workflows

**Files:**
- Create: `src/client/pages/SyncPage.tsx`
- Create: `src/client/pages/SettingsPage.tsx`
- Create: `src/client/components/SyncStatus.tsx`
- Test: `src/client/pages/SettingsPage.test.tsx`

- [ ] **Step 1: Write credential and sync-error UI tests**

```tsx
it("never renders the stored password", async () => {
  render(<SettingsPage />);
  expect(await screen.findByLabelText("教务账号")).toHaveValue("student");
  expect(screen.getByLabelText("教务密码")).toHaveValue("");
});

it("keeps the sync failure visible until the next attempt", async () => {
  render(<SyncPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("PARSER_CHANGED");
});
```

- [ ] **Step 2: Verify tests fail**

Run: `pnpm vitest run src/client/pages/SettingsPage.test.tsx`  
Expected: FAIL because settings and sync pages are missing.

- [ ] **Step 3: Implement settings, import, export, and sync pages**

Use password inputs, explicit save status, file input for Excel/CSV, direct export links, sync-run table, and a manual sync button. Disable only the action in progress; keep navigation and failure details accessible.

- [ ] **Step 4: Run UI tests**

Run: `pnpm vitest run src/client/pages/SettingsPage.test.tsx && pnpm typecheck`  
Expected: PASS; passwords never return from the API or render in the form.

- [ ] **Step 5: Commit**

```bash
git add src/client/pages src/client/components
git commit -m "feat: add sync and settings workflows"
```

## Task 11: Add macOS Launch Agent and Production Serving

**Files:**
- Create: `scripts/install-launch-agent.mjs`
- Create: `scripts/uninstall-launch-agent.mjs`
- Create: `src/server/sync/scheduler.ts`
- Modify: `src/server/index.ts`
- Modify: `package.json`
- Test: `scripts/install-launch-agent.test.mjs`

- [ ] **Step 1: Write a deterministic plist test**

Assert the generated plist binds to the current `node` executable, runs `dist-server/index.js`, sets the project working directory, enables `RunAtLoad`, and never contains credentials.

- [ ] **Step 2: Implement install and uninstall scripts**

Write `~/Library/LaunchAgents/cn.local.grade-archive.plist`, call `launchctl bootstrap gui/$UID`, and provide a matching `bootout` uninstall. Fail immediately on non-macOS.

- [ ] **Step 3: Implement the daily scheduler**

```ts
export function parseSyncTime(value: string): readonly [number, number] {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new SettingsError("同步时间必须使用 HH:mm 格式");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new SettingsError("同步时间超出有效范围");
  return [hour, minute];
}

export function millisecondsUntilNextRun(now: Date, localTime: string): number {
  const [hour, minute] = parseSyncTime(localTime);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
```

At service start, run one catch-up sync only when credentials exist and the last successful sync is older than 24 hours. Schedule the next attempt with a single timer and reschedule after every completion. A failed sync remains failed and uses the normal next daily time; do not spin in a retry loop.

- [ ] **Step 4: Serve the built client locally**

In production, register `@fastify/static` for `dist`, bind only `127.0.0.1`, and use a fixed default port overridable by a numeric environment variable. Throw on invalid port values.

- [ ] **Step 5: Verify build and scripts**

Run: `pnpm build && node --test scripts/install-launch-agent.test.mjs`  
Expected: PASS and production artifacts contain no credentials or database files.

- [ ] **Step 6: Commit**

```bash
git add scripts src/server/index.ts src/server/sync/scheduler.ts package.json
git commit -m "feat: run grade archive at macOS login"
```

## Task 12: End-to-End Verification and Local Delivery

**Files:**
- Create: `playwright.config.ts`
- Create: `tests/e2e/grade-archive.spec.ts`
- Create: `README.md`
- Modify: `.gitignore`

- [ ] **Step 1: Write the browser workflow**

```ts
test("views imported grade history and exposes sync failures", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("91.36")).toBeVisible();
  await page.getByRole("link", { name: "课程历史" }).click();
  await expect(page.getByText("数据结构与算法")).toBeVisible();
  await page.getByRole("link", { name: "同步记录" }).click();
  await expect(page.getByRole("button", { name: "立即同步" })).toBeVisible();
});
```

- [ ] **Step 2: Run the complete automated verification**

Run: `pnpm check && pnpm test:e2e`  
Expected: typecheck, unit/integration tests, production build, and browser workflow all PASS.

- [ ] **Step 3: Start the production server and perform visual QA**

Run: `pnpm start`  
Inspect desktop `1440x900` and narrow `390x844` viewports. Verify no blank chart, overlap, clipping, fake zero values, or hidden error state; verify the application binds only to `127.0.0.1`.

- [ ] **Step 4: Verify the Numbers baseline and secret absence**

Run: `pnpm vitest run src/server/import/seed-database.test.ts && rg -n "password|Cookie" dist dist-server --glob '!*.map'`  
Expected: baseline reconciliation PASS; source identifiers may appear, but no real password, cookie value, SQLite database, or Keychain output is present.

- [ ] **Step 5: Document exact local operations**

README must include install, development, build, start, launch-agent installation, database location, backup, credential removal, and the limitation that real-system parsing is verified only after the user's first local credentialed sync.

- [ ] **Step 6: Commit**

```bash
git add playwright.config.ts tests/e2e README.md .gitignore
git commit -m "test: verify local grade archive workflows"
```

## Final Verification

- [ ] Run `pnpm check` and confirm exit code `0`.
- [ ] Run `pnpm test:e2e` and confirm exit code `0`.
- [ ] Confirm dashboard values equal the Numbers baseline.
- [ ] Confirm `git status --short` contains only intentional deliverables.
- [ ] Keep `/Users/kerry-mac/Desktop/University/加权成绩.numbers` unchanged.
