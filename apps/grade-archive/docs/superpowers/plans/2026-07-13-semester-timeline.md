# Semester Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the course-history term dropdown with a clickable newest-first semester timeline that defaults to the latest term and becomes a horizontal rail on mobile.

**Architecture:** Pure domain helpers parse, label, and sort semester codes. A presentational `SemesterTimeline` renders typed items and emits selections, while `CoursesPage` derives an effective term from the current course response so synchronization preserves a valid selection and automatically falls back when a term disappears.

**Tech Stack:** TypeScript, React 19, CSS, Vitest, Testing Library, Browser plugin

---

## File Structure

- Create `src/domain/semester.ts`: parse standard term codes, return display labels, and sort codes newest first.
- Create `src/domain/semester.test.ts`: unit tests for standard labels, fallback labels, and sorting.
- Create `src/client/components/SemesterTimeline.tsx`: accessible typed timeline buttons with no data fetching.
- Create `src/client/components/SemesterTimeline.test.tsx`: render, selection, and disabled-state tests.
- Create `src/client/semester-timeline.css`: desktop vertical rail and mobile horizontal rail styles.
- Modify `src/client/pages/CoursesPage.tsx`: derive timeline items, default to latest, filter within the selected term, and preserve valid selections after reload.
- Modify `src/client/pages/CoursesPage.test.tsx`: page-level default, switching, search, synchronization, and fallback tests.

### Task 1: Add Pure Semester Parsing And Sorting

**Files:**
- Create: `src/domain/semester.ts`
- Create: `src/domain/semester.test.ts`

- [ ] **Step 1: Write the failing domain tests**

```ts
import { describe, expect, it } from "vitest";

import { describeSemester, sortTermCodesNewestFirst } from "./semester.js";

describe("semester display", () => {
  it("describes standard autumn and spring terms", () => {
    expect(describeSemester("2025-2026-1", "2025-2026-1")).toEqual({
      academicYear: "2025–2026",
      season: "秋季",
    });
    expect(describeSemester("2025-2026-2", "2025-2026-2")).toEqual({
      academicYear: "2025–2026",
      season: "春季",
    });
  });

  it("falls back to the original term name for unknown codes", () => {
    expect(describeSemester("summer-2026", "2026 暑期")).toEqual({
      academicYear: "2026 暑期",
      season: null,
    });
  });

  it("rejects a malformed academic-year range as an unknown code", () => {
    expect(describeSemester("2025-2027-1", "特殊学期")).toEqual({
      academicYear: "特殊学期",
      season: null,
    });
  });

  it("sorts term codes newest first", () => {
    expect(sortTermCodesNewestFirst([
      "2024-2025-2",
      "2025-2026-1",
      "2024-2025-1",
      "2025-2026-2",
    ])).toEqual([
      "2025-2026-2",
      "2025-2026-1",
      "2024-2025-2",
      "2024-2025-1",
    ]);
  });
});
```

- [ ] **Step 2: Run the domain test and verify RED**

Run: `pnpm vitest run src/domain/semester.test.ts`

Expected: FAIL because `src/domain/semester.ts` does not exist.

- [ ] **Step 3: Implement strict parsing and immutable sorting**

```ts
export interface SemesterDisplay {
  readonly academicYear: string;
  readonly season: "秋季" | "春季" | null;
}

const standardTerm = /^(\d{4})-(\d{4})-([12])$/;

export function describeSemester(termCode: string, termName: string): SemesterDisplay {
  const match = standardTerm.exec(termCode);
  if (match === null) return { academicYear: termName, season: null };
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end !== start + 1) return { academicYear: termName, season: null };
  return {
    academicYear: `${start}–${end}`,
    season: match[3] === "1" ? "秋季" : "春季",
  };
}

export function sortTermCodesNewestFirst(termCodes: readonly string[]): string[] {
  return [...termCodes].sort((left, right) => right.localeCompare(left));
}
```

- [ ] **Step 4: Run the domain test and verify GREEN**

Run: `pnpm vitest run src/domain/semester.test.ts`

Expected: PASS with four domain tests.

- [ ] **Step 5: Commit the domain helpers**

```bash
git add src/domain/semester.ts src/domain/semester.test.ts
git commit -m "feat: add semester display helpers"
```

### Task 2: Build The Accessible Timeline Component

**Files:**
- Create: `src/client/components/SemesterTimeline.tsx`
- Create: `src/client/components/SemesterTimeline.test.tsx`
- Create: `src/client/semester-timeline.css`

- [ ] **Step 1: Write the failing component tests**

```tsx
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SemesterTimeline } from "./SemesterTimeline";

const items = [
  { termCode: "2025-2026-2", termName: "2025-2026-2", courseCount: 10 },
  { termCode: "2025-2026-1", termName: "2025-2026-1", courseCount: 17 },
];

describe("SemesterTimeline", () => {
  afterEach(cleanup);

  it("renders the selected term and emits a new selection", () => {
    const onSelect = vi.fn();
    render(<SemesterTimeline items={items} selectedTermCode="2025-2026-2" disabled={false} onSelect={onSelect} />);

    expect(screen.queryByText("全部学期")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2025–2026 春季，10 门课程" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "2025–2026 秋季，17 门课程" }));
    expect(onSelect).toHaveBeenCalledWith("2025-2026-1");
  });

  it("disables every term while synchronization is running", () => {
    render(<SemesterTimeline items={items} selectedTermCode="2025-2026-2" disabled onSelect={vi.fn()} />);
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  });
});
```

- [ ] **Step 2: Run the component test and verify RED**

Run: `pnpm vitest run src/client/components/SemesterTimeline.test.tsx`

Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the typed presentational component**

```tsx
import { describeSemester } from "../../domain/semester.js";
import "../semester-timeline.css";

export interface SemesterTimelineItem {
  readonly termCode: string;
  readonly termName: string;
  readonly courseCount: number;
}

interface SemesterTimelineProps {
  readonly items: readonly SemesterTimelineItem[];
  readonly selectedTermCode: string | null;
  readonly disabled: boolean;
  readonly onSelect: (termCode: string) => void;
}

export function SemesterTimeline({ items, selectedTermCode, disabled, onSelect }: SemesterTimelineProps) {
  if (items.length === 0) return null;
  return <nav className="semester-timeline" aria-label="学期时间轴">
    {items.map((item) => {
      const display = describeSemester(item.termCode, item.termName);
      const title = display.season === null
        ? display.academicYear
        : `${display.academicYear} ${display.season}`;
      return <button
        className="semester-node"
        type="button"
        key={item.termCode}
        aria-label={`${title}，${item.courseCount} 门课程`}
        aria-pressed={item.termCode === selectedTermCode}
        disabled={disabled}
        onClick={() => onSelect(item.termCode)}
      >
        <i aria-hidden="true" />
        <span><strong>{display.academicYear}</strong>{display.season === null ? null : <small>{display.season}</small>}</span>
        <b>{item.courseCount} 门</b>
      </button>;
    })}
  </nav>;
}
```

- [ ] **Step 4: Add stable desktop and mobile styles**

```css
.courses-layout {
  display: grid;
  grid-template-columns: 154px minmax(0, 1fr);
}

.courses-main { min-width: 0; }

.semester-timeline {
  min-width: 0;
  padding: 12px 9px;
  border-right: 1px solid var(--border);
  background: #f7f9f9;
}

.semester-node {
  position: relative;
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 54px;
  padding: 7px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #65727a;
  text-align: left;
}

.semester-node::after {
  content: "";
  position: absolute;
  left: 11px;
  top: 35px;
  width: 1px;
  height: 38px;
  background: #cad4d7;
}

.semester-node:last-child::after { display: none; }
.semester-node:hover:not(:disabled) { background: #edf2f1; }
.semester-node[aria-pressed="true"] { background: #e5f1ed; color: #174f41; }
.semester-node:disabled { cursor: default; opacity: .62; }
.semester-node > i { width: 8px; height: 8px; border: 2px solid #a5b1b6; border-radius: 50%; background: #f7f9f9; z-index: 1; }
.semester-node[aria-pressed="true"] > i { border-color: var(--accent); background: var(--accent); }
.semester-node strong,.semester-node small { display: block; }
.semester-node strong { font-size: 10px; }
.semester-node small { margin-top: 2px; color: #7b878d; font-size: 9px; }
.semester-node b { color: #7a868c; font-size: 9px; white-space: nowrap; }

@media (max-width: 680px) {
  .courses-layout { display: block; }
  .semester-timeline { display: flex; gap: 5px; height: 70px; padding: 8px; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--border); }
  .semester-node { flex: 0 0 132px; min-height: 52px; }
  .semester-node::after { left: 90px; top: 25px; width: 47px; height: 1px; }
}
```

- [ ] **Step 5: Run component tests and verify GREEN**

Run: `pnpm vitest run src/client/components/SemesterTimeline.test.tsx`

Expected: PASS for selection and disabled behavior.

- [ ] **Step 6: Commit the component**

```bash
git add src/client/components/SemesterTimeline.tsx src/client/components/SemesterTimeline.test.tsx src/client/semester-timeline.css
git commit -m "feat: add semester timeline component"
```

### Task 3: Integrate Latest-Term State Into Course History

**Files:**
- Modify: `src/client/pages/CoursesPage.tsx:1-63`
- Modify: `src/client/pages/CoursesPage.test.tsx:6-116`

- [ ] **Step 1: Add two-term test fixtures and a failing default/switching test**

```ts
const latestCourse = {
  ...course,
  id: "jwgl:latest",
  externalId: "2025-2026-2:latest",
  courseCode: "CS202",
  name: "数据结构与算法",
  termCode: "2025-2026-2",
  termName: "2025-2026-2",
  scoreNumeric: 83,
  scoreText: "83",
};

it("defaults to the latest semester and switches from the timeline", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json([course, latestCourse])));
  render(<CoursesPage />);

  expect(await screen.findByText("数据结构与算法")).toBeInTheDocument();
  expect(screen.queryByText("高级语言程序设计")).not.toBeInTheDocument();
  expect(screen.queryByText("全部学期")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "2024–2025 秋季，1 门课程" }));
  expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
  expect(screen.queryByText("数据结构与算法")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Add a failing current-term search test**

After switching to the older term, type a course name that exists only in the latest term and assert the result count becomes zero without rendering the latest course:

```ts
fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), {
  target: { value: "数据结构" },
});
expect(screen.getByText("0 门课程")).toBeInTheDocument();
expect(screen.queryByText("数据结构与算法")).not.toBeInTheDocument();
```

- [ ] **Step 3: Add a failing synchronization selection test**

Mock `/api/courses` with sequential responses. Select the older term, synchronize, and return a refreshed response that contains the older term plus a newer `2026-2027-1` course. Assert the older course remains visible and the newly latest course does not replace the user's selection.

Then add a second case whose refreshed response removes the selected term and assert the page falls back to the newest remaining term.

- [ ] **Step 4: Run page tests and verify RED**

Run: `pnpm vitest run src/client/pages/CoursesPage.test.tsx`

Expected: FAIL because the page still exposes “全部学期”, initially renders all courses, and has no timeline buttons.

- [ ] **Step 5: Derive newest-first timeline items and the effective term**

Import `sortTermCodesNewestFirst`, `SemesterTimeline`, and `SemesterTimelineItem`. Replace `term = "all"` with a nullable user selection:

```ts
const [selectedTerm, setSelectedTerm] = useState<string | null>(null);

const terms = useMemo<SemesterTimelineItem[]>(() => {
  const grouped = new Map<string, { termName: string; courseCount: number }>();
  for (const course of courses) {
    const current = grouped.get(course.termCode);
    grouped.set(course.termCode, {
      termName: course.termName,
      courseCount: (current?.courseCount ?? 0) + 1,
    });
  }
  return sortTermCodesNewestFirst([...grouped.keys()]).map((termCode) => {
    const term = grouped.get(termCode);
    if (term === undefined) throw new Error(`学期 ${termCode} 分组结果缺失`);
    return { termCode, termName: term.termName, courseCount: term.courseCount };
  });
}, [courses]);

const activeTerm = terms.some((term) => term.termCode === selectedTerm)
  ? selectedTerm
  : terms[0]?.termCode ?? null;
```

This derived fallback preserves a valid explicit selection, ignores a newly added latest term, and automatically chooses the latest term when the explicit selection disappears.

- [ ] **Step 6: Filter only within the active term**

```ts
const filtered = useMemo(() => courses.filter((course) => {
  const haystack = `${course.name} ${course.courseCode ?? ""}`.toLocaleLowerCase("zh-CN");
  return course.termCode === activeTerm && haystack.includes(deferredQuery);
}), [activeTerm, courses, deferredQuery]);
```

- [ ] **Step 7: Replace the dropdown with timeline layout**

Wrap the existing toolbar, feedback, and table in `.courses-main`, render the timeline as the first child of `.courses-layout`, and remove `.term-filter` markup:

```tsx
return <section className="panel courses-panel">
  <div className="courses-layout">
    <SemesterTimeline
      items={terms}
      selectedTermCode={activeTerm}
      disabled={syncing}
      onSelect={setSelectedTerm}
    />
    <div className="courses-main">
      <div className="toolbar">
        <label className="search-field">...</label>
        <span className="result-count">{filtered.length} 门课程</span>
        <button ...>...</button>
      </div>
      ...feedback and table...
    </div>
  </div>
</section>;
```

- [ ] **Step 8: Run page tests and verify GREEN**

Run: `pnpm vitest run src/client/pages/CoursesPage.test.tsx`

Expected: PASS for latest default, switching, scoped search, synchronization preservation/fallback, existing sync errors, and inclusion controls.

- [ ] **Step 9: Commit course-history integration**

```bash
git add src/client/pages/CoursesPage.tsx src/client/pages/CoursesPage.test.tsx
git commit -m "feat: navigate course history by semester"
```

### Task 4: Verify, Deploy, And Exercise The Timeline

**Files:**
- Verify: all files above

- [ ] **Step 1: Run complete automated verification**

Run:

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
git diff --check
```

Expected: all Vitest tests pass, both launch-agent tests pass, type checking and production build exit zero, and `git diff --check` prints nothing.

- [ ] **Step 2: Install the verified build**

Run: `PATH=/opt/homebrew/bin:$PATH pnpm install-agent`

Expected: launchd reloads `cn.local.grade-archive` and `http://127.0.0.1:4319/api/health` returns `{"status":"ok"}`.

- [ ] **Step 3: Perform production Browser plugin QA**

At `http://127.0.0.1:4319/courses` verify:

1. The page defaults to `2025–2026 春季` and renders 10 courses.
2. “全部学期” and the term dropdown are absent.
3. Clicking `2024–2025 秋季` renders 13 courses.
4. Search filters only those 13 courses.
5. Trigger a real synchronization while an older term is selected and confirm the selection remains after `已同步 51 门课程`.
6. Timeline buttons are disabled during synchronization.
7. Console error/warn logs are empty.

- [ ] **Step 4: Verify responsive layout with screenshots**

Capture desktop at approximately 1280x800 and mobile at 390x844. Confirm the desktop timeline is vertical, the mobile timeline is horizontally scrollable above the table, controls do not overlap, and `document.documentElement.scrollWidth` equals the viewport width.

- [ ] **Step 5: Run final verification and inspect Git state**

Run:

```bash
PATH=/opt/homebrew/bin:$PATH pnpm check
/opt/homebrew/bin/node --test scripts/install-launch-agent.test.mjs
curl -fsS http://127.0.0.1:4319/api/health
git diff --check
git status --short
```

Expected: every command exits zero and the worktree is clean.
