# Course Inclusion Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Derive grade inclusion from seven exact JWGL course categories, make known categories immutable, and leave only unknown categories manually editable.

**Architecture:** A pure domain function is the single source of truth for category classification and is imported by the JWGL adapter, reconciliation logic, repository, and React page. Repository startup normalization upgrades existing official courses transactionally, while repository mutation enforcement prevents clients from overriding fixed rules.

**Tech Stack:** TypeScript, React 19, Fastify, Node SQLite, Zod, Vitest, Testing Library

---

## File Structure

- Create `src/domain/course-inclusion.ts`: exact category sets and pure rule/editability functions.
- Create `src/domain/course-inclusion.test.ts`: exhaustive rule tests for known and unknown categories.
- Modify `src/server/jwgl/client.ts`: apply the domain rule when converting official grades.
- Modify `src/server/jwgl/client.test.ts`: prove official grades receive rule-derived statuses.
- Modify `src/server/sync/grade-reconciler.ts`: fixed rules override history; unknown manual decisions survive sync.
- Modify `src/server/sync/grade-reconciler.test.ts`: cover fixed and unknown reconciliation behavior.
- Modify `src/server/db/course-repository.ts`: normalize existing official rows and reject fixed-category mutations.
- Modify `src/server/db/course-repository.test.ts`: cover idempotent normalization and mutation enforcement.
- Modify `src/server/index.ts`: run normalization once during server startup.
- Modify `src/server/api/grades.test.ts`: verify fixed-category PATCH rejection and unknown-category PATCH success.
- Modify `src/client/pages/CoursesPage.tsx`: render fixed status text and unknown-category select controls.
- Modify `src/client/pages/CoursesPage.test.tsx`: verify control visibility and unknown-category editing.
- Modify `src/client/styles.css`: style fixed status labels without adding a new visual system.

### Task 1: Add The Pure Category Rule

**Files:**
- Create: `src/domain/course-inclusion.ts`
- Create: `src/domain/course-inclusion.test.ts`

- [ ] **Step 1: Write the failing domain tests**

```ts
import { describe, expect, it } from "vitest";

import { inclusionStatusForCategory, isInclusionEditable } from "./course-inclusion.js";

describe("course inclusion category rules", () => {
  it.each([
    "公共基础必修课",
    "学科基础必修课",
    "实践环节必修课",
    "专业选修课",
  ])("includes %s", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("included");
    expect(isInclusionEditable(category)).toBe(false);
  });

  it.each(["通识教育选修课", "校选修课", "自主课程"])("excludes %s", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("excluded");
    expect(isInclusionEditable(category)).toBe(false);
  });

  it.each([null, "", "新课程类别"])("leaves %s pending and editable", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("pending");
    expect(isInclusionEditable(category)).toBe(true);
  });

  it("uses exact category names", () => {
    expect(inclusionStatusForCategory("公共基础必修课（旧）")).toBe("pending");
  });
});
```

- [ ] **Step 2: Run the domain test and verify RED**

Run: `pnpm vitest run src/domain/course-inclusion.test.ts`

Expected: FAIL because `src/domain/course-inclusion.ts` does not exist.

- [ ] **Step 3: Implement the exact rule**

```ts
import type { InclusionStatus } from "./course.js";

const includedCategories = new Set([
  "公共基础必修课",
  "学科基础必修课",
  "实践环节必修课",
  "专业选修课",
]);

const excludedCategories = new Set([
  "通识教育选修课",
  "校选修课",
  "自主课程",
]);

export function inclusionStatusForCategory(category: string | null): InclusionStatus {
  if (category !== null && includedCategories.has(category)) return "included";
  if (category !== null && excludedCategories.has(category)) return "excluded";
  return "pending";
}

export function isInclusionEditable(category: string | null): boolean {
  return inclusionStatusForCategory(category) === "pending";
}
```

- [ ] **Step 4: Run the domain test and verify GREEN**

Run: `pnpm vitest run src/domain/course-inclusion.test.ts`

Expected: PASS for all known, unknown, empty, and exact-match cases.

- [ ] **Step 5: Commit the domain rule**

```bash
git add src/domain/course-inclusion.ts src/domain/course-inclusion.test.ts
git commit -m "feat: define course inclusion rules"
```

### Task 2: Apply Rules During Official Synchronization

**Files:**
- Modify: `src/server/jwgl/client.ts:207-219`
- Modify: `src/server/jwgl/client.test.ts:25-103`
- Modify: `src/server/sync/grade-reconciler.ts:43-100`
- Modify: `src/server/sync/grade-reconciler.test.ts:25-104`
- Modify: `src/server/sync/sync-service.test.ts:67-91`

- [ ] **Step 1: Add failing adapter and reconciliation tests**

Add `kcxzmc: "学科基础必修课"` to a mocked JWGL row and assert:

```ts
expect(grades[0]).toMatchObject({
  category: "学科基础必修课",
  inclusionStatus: "included",
  inclusionSource: "rule",
});
```

Replace the old Numbers-transfer expectations with these two focused reconciliation tests:

```ts
it("keeps fixed category rules over previous decisions", () => {
  const existing = course({ inclusionStatus: "excluded", inclusionSource: "manual" });
  const official = course({ inclusionStatus: "included", inclusionSource: "rule" });

  expect(reconcileOfficialHistory([existing], [official])).toEqual([official]);
});

it("keeps a manual decision for an unknown category", () => {
  const existing = course({ category: "新课程类别", inclusionStatus: "excluded", inclusionSource: "manual" });
  const official = course({ category: "新课程类别", inclusionStatus: "pending", inclusionSource: "rule" });

  expect(reconcileOfficialHistory([existing], [official])).toEqual([
    { ...official, inclusionStatus: "excluded", inclusionSource: "manual" },
  ]);
});
```

Update the successful sync expectation so the known official category finishes as `included` from `rule`, not `numbers_import`.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `pnpm vitest run src/server/jwgl/client.test.ts src/server/sync/grade-reconciler.test.ts src/server/sync/sync-service.test.ts`

Expected: FAIL because the adapter still emits `pending` and reconciliation still preserves earlier decisions for known categories.

- [ ] **Step 3: Apply the domain rule in the JWGL adapter**

Import `inclusionStatusForCategory` and construct each official course with:

```ts
const inclusionStatus = inclusionStatusForCategory(grade.category);
return {
  id: `jwgl:${grade.termCode}:${grade.externalId}`,
  externalId: `${grade.termCode}:${grade.externalId}`,
  courseCode: grade.courseCode,
  name: grade.name,
  termCode: grade.termCode,
  termName: grade.termName,
  scoreNumeric: grade.scoreNumeric,
  scoreText: grade.scoreText,
  credits: grade.credits,
  category: grade.category,
  inclusionStatus,
  inclusionSource: "rule",
  source: "jwgl",
} satisfies Course;
```

- [ ] **Step 4: Restrict reconciliation preservation to unknown categories**

When an official row matches an existing JWGL row, preserve the previous decision only when the incoming category is editable and the previous source is manual:

```ts
const previous = existingJwgl.get(course.externalId);
return previous !== undefined && isInclusionEditable(course.category) && previous.inclusionSource === "manual"
  ? { ...course, inclusionStatus: previous.inclusionStatus, inclusionSource: "manual" }
  : course;
```

Keep Numbers matching for transition integrity, but remove the block that transfers Numbers inclusion fields. Known official categories retain their rule result and unknown official categories remain pending.

- [ ] **Step 5: Run focused synchronization tests and verify GREEN**

Run: `pnpm vitest run src/server/jwgl/client.test.ts src/server/sync/grade-reconciler.test.ts src/server/sync/sync-service.test.ts`

Expected: PASS with fixed categories rule-owned and unknown manual decisions preserved.

- [ ] **Step 6: Commit synchronization behavior**

```bash
git add src/server/jwgl/client.ts src/server/jwgl/client.test.ts src/server/sync/grade-reconciler.ts src/server/sync/grade-reconciler.test.ts src/server/sync/sync-service.test.ts
git commit -m "feat: apply inclusion rules during synchronization"
```

### Task 3: Normalize Existing Data And Enforce Mutations

**Files:**
- Modify: `src/server/db/course-repository.ts:31-215`
- Modify: `src/server/db/course-repository.test.ts:26-107`
- Modify: `src/server/index.ts:38-47`

- [ ] **Step 1: Write failing repository tests**

```ts
it("normalizes official courses from category rules idempotently", () => {
  const repository = new CourseRepository(createDatabase(":memory:"));
  repository.upsertMany([
    course({ source: "jwgl", category: "公共基础必修课", inclusionStatus: "excluded", inclusionSource: "manual" }),
    course({ id: "unknown", externalId: "unknown", source: "jwgl", category: "新课程类别", inclusionStatus: "excluded", inclusionSource: "manual" }),
  ]);

  expect(repository.normalizeInclusionRules()).toBe(1);
  expect(repository.normalizeInclusionRules()).toBe(0);
  expect(repository.list().find((course) => course.id === "course-1")).toMatchObject({
    inclusionStatus: "included",
    inclusionSource: "rule",
  });
  expect(repository.list().find((course) => course.id === "unknown")).toMatchObject({
    inclusionStatus: "excluded",
    inclusionSource: "manual",
  });
});

it("rejects manual changes to fixed categories", () => {
  const repository = new CourseRepository(createDatabase(":memory:"));
  repository.upsertMany([course({ source: "jwgl", category: "学科基础必修课" })]);

  expect(() => repository.setInclusion("course-1", "excluded")).toThrowError(/课程类别固定/);
});

it("allows manual changes to unknown categories", () => {
  const repository = new CourseRepository(createDatabase(":memory:"));
  repository.upsertMany([course({ source: "jwgl", category: "新课程类别", inclusionStatus: "pending", inclusionSource: "rule" })]);

  repository.setInclusion("course-1", "excluded");

  expect(repository.list()[0]).toMatchObject({ inclusionStatus: "excluded", inclusionSource: "manual" });
});
```

- [ ] **Step 2: Run the repository test and verify RED**

Run: `pnpm vitest run src/server/db/course-repository.test.ts`

Expected: FAIL because normalization is absent and fixed categories are still mutable.

- [ ] **Step 3: Implement transactional normalization**

Add `normalizeInclusionRules()` to `CourseRepository`. Read only `source = 'jwgl'` courses, calculate the expected status with `inclusionStatusForCategory`, and update inside `BEGIN IMMEDIATE`:

```ts
normalizeInclusionRules(): number {
  const courses = this.list().filter((course) => course.source === "jwgl");
  const update = this.database.prepare(`
    UPDATE courses
    SET inclusion_status = ?, inclusion_source = 'rule', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  let changed = 0;
  this.database.exec("BEGIN IMMEDIATE");
  try {
    for (const course of courses) {
      const expected = inclusionStatusForCategory(course.category);
      if (expected === "pending" && course.inclusionSource === "manual") continue;
      if (course.inclusionStatus === expected && course.inclusionSource === "rule") continue;
      changed += Number(update.run(expected, course.id).changes);
    }
    this.database.exec("COMMIT");
    return changed;
  } catch (error) {
    this.database.exec("ROLLBACK");
    throw error;
  }
}
```

- [ ] **Step 4: Enforce editability inside `setInclusion`**

Read and validate the course category before updating:

```ts
const row = this.database.prepare("SELECT category FROM courses WHERE id = ?").get(id);
const course = z.object({ category: z.string().nullable() }).safeParse(row);
if (!course.success) throw new DataIntegrityError(`找不到课程 ${id}`, { cause: course.error });
if (!isInclusionEditable(course.data.category)) {
  throw new InvalidCourseError(id, "计入状态由课程类别固定");
}
```

Then retain the existing update that records `inclusion_source = 'manual'`.

- [ ] **Step 5: Normalize after initial seeding at startup**

In `buildServer`, keep `seedNumbersData(courses, ranks)` and immediately call:

```ts
courses.normalizeInclusionRules();
```

This leaves a Numbers-only first-run database unchanged and upgrades existing JWGL rows on every startup idempotently.

- [ ] **Step 6: Run repository and server tests and verify GREEN**

Run: `pnpm vitest run src/server/db/course-repository.test.ts src/server/index.test.ts`

Expected: PASS, including repeated normalization with zero second-run changes.

- [ ] **Step 7: Commit persistence enforcement**

```bash
git add src/server/db/course-repository.ts src/server/db/course-repository.test.ts src/server/index.ts
git commit -m "feat: enforce fixed inclusion states"
```

### Task 4: Expose The API Constraint

**Files:**
- Modify: `src/server/api/grades.test.ts:55-74`

- [ ] **Step 1: Replace the broad manual override test with fixed and unknown cases**

Use an in-memory database passed to `buildServer`, insert one known-category JWGL course and one unknown-category JWGL course through `CourseRepository`, then assert:

```ts
expect(fixedResponse.statusCode).toBe(400);
expect(fixedResponse.json()).toMatchObject({
  code: "INVALID_COURSE",
  message: expect.stringMatching(/课程类别固定/),
});

expect(unknownResponse.statusCode).toBe(204);
expect(repository.list().find((course) => course.id === "unknown")).toMatchObject({
  inclusionStatus: "excluded",
  inclusionSource: "manual",
});
```

- [ ] **Step 2: Run the API test and verify it reflects repository enforcement**

Run: `pnpm vitest run src/server/api/grades.test.ts`

Expected: PASS because Task 3 enforces the rule at the repository boundary. If it fails, fix only fixture setup or error mapping; do not duplicate the category rule in the route.

- [ ] **Step 3: Commit API coverage**

```bash
git add src/server/api/grades.test.ts
git commit -m "test: cover inclusion mutation constraints"
```

### Task 5: Render Fixed States And Editable Exceptions

**Files:**
- Modify: `src/client/pages/CoursesPage.tsx:1-58`
- Modify: `src/client/pages/CoursesPage.test.tsx:6-82`
- Modify: `src/client/styles.css`

- [ ] **Step 1: Write the failing page tests**

Render one known course and one unknown-category course:

```ts
const unknownCourse = {
  ...course,
  id: "jwgl:unknown",
  externalId: "2024-2025-1:unknown",
  name: "新课程",
  category: "新课程类别",
  inclusionStatus: "pending",
  inclusionSource: "rule",
};
```

Assert only the unknown course has a select and that changing it sends the PATCH:

```ts
expect(screen.queryByRole("combobox", { name: "高级语言程序设计计入状态" })).not.toBeInTheDocument();
expect(screen.getByText("计入", { selector: ".status-text" })).toBeInTheDocument();

const select = screen.getByRole("combobox", { name: "新课程计入状态" });
fireEvent.change(select, { target: { value: "excluded" } });
await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
  "/api/courses/jwgl%3Aunknown/inclusion",
  expect.objectContaining({ method: "PATCH" }),
));
```

- [ ] **Step 2: Run the page test and verify RED**

Run: `pnpm vitest run src/client/pages/CoursesPage.test.tsx`

Expected: FAIL because every course currently renders a select.

- [ ] **Step 3: Render from the shared domain rule**

Import `isInclusionEditable` from `../../domain/course-inclusion` and replace the status cell with:

```tsx
<td>{isInclusionEditable(course.category)
  ? <select
      className={`status-select ${course.inclusionStatus}`}
      aria-label={`${course.name}计入状态`}
      value={course.inclusionStatus}
      disabled={syncing || savingId === course.id}
      onChange={(event) => void update(course.id, event.target.value as InclusionStatus)}
    >
      {Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  : <span className={`status-text ${course.inclusionStatus}`}>{statusLabel[course.inclusionStatus]}</span>}
</td>
```

- [ ] **Step 4: Add restrained fixed-state styling**

```css
.status-text{display:inline-block;min-width:82px;font-size:11px;font-weight:650}
.status-text.included{color:#11634f}
.status-text.excluded{color:#6e5653}
```

- [ ] **Step 5: Run the page test and verify GREEN**

Run: `pnpm vitest run src/client/pages/CoursesPage.test.tsx`

Expected: PASS with fixed text for known categories and one functional select for the unknown category.

- [ ] **Step 6: Commit the course page change**

```bash
git add src/client/pages/CoursesPage.tsx src/client/pages/CoursesPage.test.tsx src/client/styles.css
git commit -m "feat: limit inclusion controls to unknown courses"
```

### Task 6: Verify, Upgrade, Deploy, And Exercise The Real App

**Files:**
- Verify: all files above
- Runtime database: `~/Library/Application Support/GradeArchive/grades.sqlite`

- [ ] **Step 1: Run complete automated verification**

Run:

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
git diff --check
```

Expected: all Vitest files pass, both launch-agent tests pass, type checking and production build exit zero, and `git diff --check` prints nothing.

- [ ] **Step 2: Record the live baseline before upgrading**

Run:

```bash
sqlite3 -header -column "$HOME/Library/Application Support/GradeArchive/grades.sqlite" \
  "SELECT inclusion_status, COUNT(*) AS courses FROM courses WHERE source='jwgl' GROUP BY inclusion_status;"
```

Expected: 51 JWGL courses: 35 included and 16 excluded.

- [ ] **Step 3: Install and restart the local agent**

Run: `PATH=/opt/homebrew/bin:$PATH pnpm install-agent`

Expected: launchd reloads `cn.local.grade-archive` and the server starts at `http://127.0.0.1:4319`.

- [ ] **Step 4: Verify the startup normalization and grade baseline**

Run:

```bash
curl -fsS http://127.0.0.1:4319/api/health
sqlite3 -header -column "$HOME/Library/Application Support/GradeArchive/grades.sqlite" \
  "SELECT inclusion_source, inclusion_status, COUNT(*) AS courses FROM courses WHERE source='jwgl' GROUP BY inclusion_source, inclusion_status;"
curl -fsS http://127.0.0.1:4319/api/dashboard
```

Expected: health is `{"status":"ok"}`, all 51 known-category JWGL courses use `inclusion_source = rule`, there are no pending courses, and the dashboard remains at weighted average `91.361581920904`, included credits `88.5`, weighted points `8085.5`.

- [ ] **Step 5: Perform Browser plugin QA**

Use the existing in-app Browser tab and verify:

1. `/courses` loads with 51 courses and no framework overlay.
2. Known categories render status text and no per-course combobox.
3. The “立即同步” interaction finishes with `已同步 51 门课程`.
4. Statuses and totals remain unchanged after synchronization.
5. Console error/warn logs are empty.
6. Desktop and 390x844 mobile layouts have no overlap or page-level horizontal overflow.

To verify the unknown-category control without changing production data, create a disposable database and run the built app on port 4320:

```bash
rm -f /tmp/grade-archive-inclusion-qa.sqlite
sqlite3 "$HOME/Library/Application Support/GradeArchive/grades.sqlite" ".backup '/tmp/grade-archive-inclusion-qa.sqlite'"
sqlite3 /tmp/grade-archive-inclusion-qa.sqlite "
  INSERT INTO courses (
    id, external_id, dedupe_key, course_code, name, term_code, term_name,
    score_numeric, score_text, credits, category,
    inclusion_status, inclusion_source, source
  ) VALUES (
    'qa:unknown', 'qa:unknown', 'qa-term|qa101|1.0000', 'QA101', '规则待确认课程',
    'qa-term', '规则测试', 88, '88', 1, '新课程类别', 'pending', 'rule', 'jwgl'
  );
"
GRADE_ARCHIVE_DATABASE=/tmp/grade-archive-inclusion-qa.sqlite \
GRADE_ARCHIVE_PORT=4320 GRADE_ARCHIVE_SERVE_STATIC=1 \
/opt/homebrew/bin/node dist-server/server/index.js
```

Open `http://127.0.0.1:4320/courses`, confirm only “规则待确认课程” has a status combobox, change it to “不计入”, and confirm the row remains editable after reload. Stop the temporary server and remove the disposable database after QA.

- [ ] **Step 6: Run final verification and inspect Git state**

Run:

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
curl -fsS http://127.0.0.1:4319/api/health
git diff --check
git status --short
```

Expected: every command exits zero and the worktree contains only intentional plan-progress metadata, if any.
