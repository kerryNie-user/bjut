# JWGL Authoritative History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Query every discovered JWGL term separately, replace duplicate Numbers/JWGL course rows with one authoritative JWGL history, and preserve Numbers-derived inclusion decisions and rank snapshots.

**Architecture:** The JWGL adapter performs one discovery query and verified per-term queries. A pure reconciler transfers inclusion metadata before a repository transaction replaces transitional course rows. The sync service orchestrates fetch, reconcile, and atomic persistence without partial writes.

**Tech Stack:** TypeScript, Node.js Fetch, Cheerio, Zod, Fastify, `node:sqlite`, Vitest, React.

---

## File Map

- Modify `src/server/jwgl/parser.ts`: retain raw `xnm` and `xqm` codes in parsed grade records.
- Modify `src/server/jwgl/parser.test.ts`: verify raw term codes and empty result parsing.
- Modify `src/server/jwgl/client.ts`: discover actual terms, query each term, and compare ID sets.
- Modify `src/server/jwgl/client.test.ts`: simulate multiple terms and incomplete term results.
- Create `src/server/sync/grade-reconciler.ts`: pure Numbers-to-JWGL inclusion migration.
- Create `src/server/sync/grade-reconciler.test.ts`: verify matching, ambiguity, missing records, and preservation precedence.
- Modify `src/server/db/course-repository.ts`: atomically replace transitional history rows.
- Modify `src/server/db/course-repository.test.ts`: verify replacement and rollback.
- Modify `src/server/sync/sync-service.ts`: reconcile before persistence.
- Modify `src/server/sync/sync-service.test.ts`: verify no write on reconciliation failure.

### Task 1: Preserve The Existing TLS And Redirect Fix

**Files:**
- Create: `certificates/globalsign-rsa-ov-ssl-ca-2018.pem`
- Modify: `scripts/install-launch-agent.mjs`
- Test: `scripts/install-launch-agent.test.mjs`
- Modify: `src/server/jwgl/client.ts`
- Test: `src/server/jwgl/client.test.ts`

- [ ] **Step 1: Verify the existing uncommitted fix**

Run:

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
```

Expected: 32 Vitest tests and 2 launch-agent tests pass.

- [ ] **Step 2: Commit only the verified existing fix**

```bash
git add certificates scripts/install-launch-agent.mjs scripts/install-launch-agent.test.mjs \
  src/server/jwgl/client.ts src/server/jwgl/client.test.ts
git commit -m "fix: authenticate against incomplete JWGL TLS chain"
```

### Task 2: Preserve Raw Term Codes In Parsed Grades

**Files:**
- Modify: `src/server/jwgl/parser.ts`
- Test: `src/server/jwgl/parser.test.ts`

- [ ] **Step 1: Write failing parser assertions**

Extend the expected `ExternalGrade` in `parser.test.ts`:

```ts
expect(parseGradePayload(payload)[0]).toMatchObject({
  yearCode: "2025",
  semesterCode: "3",
  termCode: "2025-2026-1",
});
expect(parseGradePayload({ items: [] })).toEqual([]);
```

- [ ] **Step 2: Run the focused test and verify RED**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/jwgl/parser.test.ts
```

Expected: FAIL because `yearCode` and `semesterCode` are absent.

- [ ] **Step 3: Add the raw fields**

Update `ExternalGrade` and the mapper:

```ts
export interface ExternalGrade {
  readonly externalId: string;
  readonly yearCode: string;
  readonly semesterCode: string;
  readonly courseCode: string;
  readonly name: string;
  readonly termCode: string;
  readonly termName: string;
  readonly scoreNumeric: number | null;
  readonly scoreText: string;
  readonly credits: number;
  readonly category: string | null;
}

return {
  externalId: item.jxb_id,
  yearCode: item.xnm,
  semesterCode: item.xqm,
  courseCode: item.kch,
  name: item.kcmc,
  termCode: code,
  termName: code,
  scoreNumeric: Number.isFinite(numeric) ? numeric : null,
  scoreText: item.cj,
  credits,
  category: item.kcxzmc?.trim() || null,
};
```

- [ ] **Step 4: Verify GREEN and commit**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/jwgl/parser.test.ts
git add src/server/jwgl/parser.ts src/server/jwgl/parser.test.ts
git commit -m "feat: retain JWGL term query codes"
```

### Task 3: Query And Verify Every Discovered Term

**Files:**
- Modify: `src/server/jwgl/client.ts`
- Test: `src/server/jwgl/client.test.ts`

- [ ] **Step 1: Replace the test server's single result with two terms**

Record every grade-query form body in `client.test.ts`. Return two items for the empty discovery query and one matching item for each explicit query:

```ts
const gradeQueries: URLSearchParams[] = [];

if (url.pathname === "/cjcx/cjcx_cxDgXscj.html") {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const query = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  gradeQueries.push(query);
  const key = `${query.get("xnm") ?? ""}:${query.get("xqm") ?? ""}`;
  const items = key === ":" ? [termOne, termTwo] : key === "2024:3" ? [termOne] : [termTwo];
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ items }));
  return;
}
```

Assert the exact sequence:

```ts
expect(gradeQueries.map((query) => [query.get("xnm"), query.get("xqm")])).toEqual([
  ["", ""],
  ["2024", "3"],
  ["2024", "12"],
]);
```

- [ ] **Step 2: Run the test and verify RED**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/jwgl/client.test.ts
```

Expected: FAIL because only the empty query is sent.

- [ ] **Step 3: Implement discovery, per-term queries, and parity validation**

Add focused helpers in `client.ts`:

```ts
interface GradeTerm {
  readonly yearCode: string;
  readonly semesterCode: string;
}

function discoveredTerms(grades: readonly ExternalGrade[]): GradeTerm[] {
  const terms = new Map<string, GradeTerm>();
  for (const grade of grades) {
    const term = { yearCode: grade.yearCode, semesterCode: grade.semesterCode };
    terms.set(`${term.yearCode}:${term.semesterCode}`, term);
  }
  return [...terms.values()].sort((left, right) =>
    left.yearCode.localeCompare(right.yearCode) || Number(left.semesterCode) - Number(right.semesterCode),
  );
}

function assertSameGrades(summary: readonly ExternalGrade[], detailed: readonly ExternalGrade[]): void {
  const identity = (grade: ExternalGrade) =>
    `${grade.yearCode}:${grade.semesterCode}:${grade.externalId}`;
  const expected = new Set(summary.map(identity));
  const actual = new Set(detailed.map(identity));
  if (expected.size !== actual.size || [...expected].some((id) => !actual.has(id))) {
    throw new ParserChangedError("逐学期成绩与汇总查询不一致");
  }
}
```

Extract the existing grade request into a private `queryGrades(session, baseUrl, term?)` method. It must set `xnm` and `xqm` to empty strings for discovery and explicit values for detailed calls. When a detailed request throws an `AppError`, rethrow an `AppError` with the same code and message prefix `查询 <yearCode>-<semesterCode> 失败：`, retaining the original as `cause`. Query discovered terms sequentially, concatenate their parsed results, call `assertSameGrades`, and map only the detailed results to `Course`.

- [ ] **Step 4: Add an incomplete-result test**

Make one explicit term response return `items: []` and assert:

```ts
await expect(client.fetchGrades(credentials)).rejects.toMatchObject({
  code: "PARSER_CHANGED",
  message: "逐学期成绩与汇总查询不一致",
});
```

- [ ] **Step 5: Run tests and commit**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/jwgl/client.test.ts src/server/jwgl/parser.test.ts
git add src/server/jwgl/client.ts src/server/jwgl/client.test.ts
git commit -m "feat: verify JWGL grades term by term"
```

### Task 4: Reconcile Numbers Inclusion Into Official Grades

**Files:**
- Create: `src/server/sync/grade-reconciler.ts`
- Create: `src/server/sync/grade-reconciler.test.ts`

- [ ] **Step 1: Write failing reconciliation tests**

Cover these cases with typed `Course` fixtures:

```ts
expect(reconcileOfficialHistory([numbersCourse, pendingJwgl], [freshJwgl])).toEqual([
  expect.objectContaining({
    id: freshJwgl.id,
    source: "jwgl",
    inclusionStatus: numbersCourse.inclusionStatus,
    inclusionSource: numbersCourse.inclusionSource,
  }),
]);

expect(() => reconcileOfficialHistory([numbersCourse], [candidateA, candidateB])).toThrowError(
  /存在多个教务匹配/,
);
expect(() => reconcileOfficialHistory([numbersCourse], [])).toThrowError(/找不到教务成绩/);
```

Also assert that an existing JWGL `manual` status wins over Numbers and that an unscored future Numbers course is omitted without error.

- [ ] **Step 2: Run the new test and verify RED**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/sync/grade-reconciler.test.ts
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement deterministic matching**

Create the pure module with these functions:

```ts
function normalizeName(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("zh-CN").replace(/[\s()（）\-ⅠⅡⅢⅣa-z]/g, "");
}

function lcsLength(left: string, right: string): number {
  const row = Array<number>(right.length + 1).fill(0);
  for (const leftCharacter of left) {
    let diagonal = 0;
    for (let index = 1; index <= right.length; index += 1) {
      const previous = row[index] ?? 0;
      row[index] = leftCharacter === right[index - 1]
        ? diagonal + 1
        : Math.max(row[index] ?? 0, row[index - 1] ?? 0);
      diagonal = previous;
    }
  }
  return row[right.length] ?? 0;
}

function namesMatch(left: string, right: string): boolean {
  const normalizedLeft = normalizeName(left);
  const normalizedRight = normalizeName(right);
  const shorter = Math.min(normalizedLeft.length, normalizedRight.length);
  return shorter > 0 && lcsLength(normalizedLeft, normalizedRight) / shorter >= 0.6;
}
```

Export:

```ts
export function reconcileOfficialHistory(
  existing: readonly Course[],
  official: readonly Course[],
): Course[]
```

For every scored Numbers course, require exactly one official candidate with equal term, credit, score text and `namesMatch`. Consume each candidate once. Preserve existing JWGL inclusion by external ID, with `manual` taking precedence; otherwise transfer the matched Numbers inclusion. Throw `DataIntegrityError` for zero or multiple candidates. Return only official `jwgl` courses.

- [ ] **Step 4: Verify GREEN and commit**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/sync/grade-reconciler.test.ts
git add src/server/sync/grade-reconciler.ts src/server/sync/grade-reconciler.test.ts
git commit -m "feat: migrate Numbers inclusion to JWGL grades"
```

### Task 5: Atomically Replace Transitional Course History

**Files:**
- Modify: `src/server/db/course-repository.ts`
- Test: `src/server/db/course-repository.test.ts`

- [ ] **Step 1: Write failing repository tests**

Seed one Numbers row, one stale JWGL row, and one unrelated CSV row. Call the new method and assert Numbers/stale JWGL rows are gone, official rows exist, and CSV remains. Add a duplicate official input and assert the transaction rolls back.

```ts
const result = repository.replaceAuthoritativeHistory([officialCourse]);
expect(result).toEqual({ inserted: 1, updated: 0 });
expect(repository.list().map((course) => course.source).sort()).toEqual(["csv", "jwgl"]);
```

- [ ] **Step 2: Run the focused test and verify RED**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/db/course-repository.test.ts
```

Expected: FAIL because `replaceAuthoritativeHistory` does not exist.

- [ ] **Step 3: Implement one transaction**

Add:

```ts
replaceAuthoritativeHistory(courses: readonly Course[]): { readonly inserted: number; readonly updated: number }
```

Before `BEGIN IMMEDIATE`, count existing JWGL external IDs for metrics. Inside the transaction:

1. Delete `source IN ('numbers', 'jwgl')`.
2. For each official course, delete any remaining row with the same `dedupe_key` so authoritative data supersedes an imported duplicate.
3. Insert the complete official row using `courseDedupeKey` and plain `INSERT`.
4. Commit; roll back and rethrow any error.

Do not catch constraint errors or convert them to success.

- [ ] **Step 4: Verify GREEN and commit**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/db/course-repository.test.ts
git add src/server/db/course-repository.ts src/server/db/course-repository.test.ts
git commit -m "feat: atomically replace authoritative grade history"
```

### Task 6: Wire Reconciliation Into Sync

**Files:**
- Modify: `src/server/sync/sync-service.ts`
- Test: `src/server/sync/sync-service.test.ts`

- [ ] **Step 1: Write failing sync tests**

Seed duplicate Numbers/JWGL rows, run a successful adapter response, and assert the repository contains only reconciled JWGL history. Add an unmatched scored Numbers course, expect `DATA_INTEGRITY`, and assert every original row remains.

- [ ] **Step 2: Run the focused test and verify RED**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/sync/sync-service.test.ts
```

- [ ] **Step 3: Reconcile before the repository transaction**

Replace the current upsert call with:

```ts
const grades = await this.adapter.fetchGrades({ baseUrl, username, password });
const reconciled = reconcileOfficialHistory(this.courses.list(), grades);
const result = this.courses.replaceAuthoritativeHistory(reconciled);
this.syncRuns.succeed(runId, reconciled.length, result.inserted, result.updated);
```

The existing catch block must continue to record the original `AppError.code` and rethrow.

- [ ] **Step 4: Run focused and full checks**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm vitest run src/server/sync/sync-service.test.ts
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
```

Expected: all tests, type checks, and production build pass.

- [ ] **Step 5: Commit**

```bash
git add src/server/sync/sync-service.ts src/server/sync/sync-service.test.ts
git commit -m "feat: make JWGL history authoritative"
```

### Task 7: Back Up, Deploy, Migrate, And Verify

**Files:**
- Runtime database: `~/Library/Application Support/GradeArchive/grades.sqlite`
- Runtime deployment: `~/Library/Application Support/GradeArchive/app`

- [ ] **Step 1: Create a SQLite backup before migration**

```bash
mkdir -p "$HOME/Library/Application Support/GradeArchive/backups"
sqlite3 "$HOME/Library/Application Support/GradeArchive/grades.sqlite" \
  ".backup '$HOME/Library/Application Support/GradeArchive/backups/pre-jwgl-authoritative.sqlite'"
sqlite3 "$HOME/Library/Application Support/GradeArchive/backups/pre-jwgl-authoritative.sqlite" \
  "PRAGMA integrity_check;"
```

Expected: `ok`.

- [ ] **Step 2: Deploy the verified build**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm install-agent
curl -fsS http://127.0.0.1:4319/api/health
```

Expected: `{"status":"ok"}`.

- [ ] **Step 3: Trigger one real sync with the local CSRF token**

Use a Node script that reads `/api/session`, posts `/api/sync` with local `Origin` and `x-csrf-token`, prints only the typed sync result, and exits nonzero for non-2xx status. Never print credentials or cookies.

Expected: status `succeeded`, 51 fetched for the current account, and no error code.

- [ ] **Step 4: Verify the migrated database invariants**

```bash
sqlite3 "$HOME/Library/Application Support/GradeArchive/grades.sqlite" "
SELECT source, COUNT(*) FROM courses GROUP BY source;
SELECT COUNT(*) FROM courses WHERE source = 'numbers';
"
curl -fsS http://127.0.0.1:4319/api/dashboard
```

Expected: 51 `jwgl` courses, zero Numbers courses, and baseline weighted values remain `91.361581920904`, `88.5`, and `8085.5`.

- [ ] **Step 5: Validate the rendered workflow**

Using the Browser plugin, reload `/courses` and `/sync`; verify one row per official course, source `jwgl`, latest sync success, no error banner, and no console errors. Exercise term filtering and confirm the four populated terms render 13, 11, 17, and 10 courses.

- [ ] **Step 6: Final verification**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
git diff --check
git status --short
```

Report the backup path, live sync counts, database invariants, test totals, and any remaining pending inclusion records.
