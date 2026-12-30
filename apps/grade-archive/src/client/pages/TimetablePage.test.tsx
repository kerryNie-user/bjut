import { ToastProvider } from "../components/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TimetablePage } from "./TimetablePage";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const term = {
  code: "2026-2027-1",
  year: 2026,
  semester: 1,
  startDate: null,
  maxWeek: 16,
};
const oldTerm = { ...term, code: "2025-2026-2", year: 2025, semester: 2 };
const lesson = {
  key: "a",
  name: "操作系统",
  courseCode: "CS1",
  teacher: "教师",
  location: "1教",
  campusId: "1",
  campus: "本部",
  day: 1,
  startPeriod: 1,
  endPeriod: 2,
  weeks: [1],
  weekText: "1周",
  note: "",
};
function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}
let holdSync = false;
let releaseSync: (() => void) | undefined;
it("switches weeks and semesters without losing cached lessons after a sync failure", async () => {
  const syncUrls: string[] = [];
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-09-08T02:00:00Z'));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/session")
        return response({ csrfToken: "x".repeat(32) });
      if (url.includes("/sync")) {
        syncUrls.push(url);
        if (holdSync) await new Promise<void>((resolve) => { releaseSync = resolve; });
        return response(
          { code: "REMOTE_REQUEST_FAILED", message: "教务暂时不可达" },
          502,
        );
      }
      const selected = url.includes("2025-2026-2") ? oldTerm : term;
      return response({
        currentTerm: term.code,
        terms: [
          { ...term, checkedAt: null },
          { ...oldTerm, checkedAt: null },
        ],
        revisions: [
          {
            id: 1,
            termCode: selected.code,
            observedAt: "2026-09-06T10:00:00Z",
            lessonCount: 1,
            added: 1,
            removed: 0,
          },
        ],
        snapshot: {
          term: selected,
          revision: {
            id: 1,
            termCode: selected.code,
            observedAt: "2026-09-06T10:00:00Z",
            lessonCount: 1,
            added: 1,
            removed: 0,
          },
          lessons: [
            { ...lesson, name: selected === oldTerm ? "历史课程" : "操作系统" },
            { ...lesson, key: "b", name: "第三周课程", weeks: [3] },
          ],
          periods: [],
        },
      });
    }),
  );
  render(
    <ToastProvider>
      <TimetablePage />
    </ToastProvider>,
  );
  expect((await screen.findAllByText("操作系统")).length).toBeGreaterThan(0);
  expect((await screen.findByText("教务暂时不可达")).closest(".toast")).toHaveClass("error");
  const week = screen.getByRole("combobox", { name: "教学周" });
  fireEvent.click(week);
  expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual(["第 1 周", "第 3 周"]);
  fireEvent.keyDown(week, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "历史版本" })).not.toBeInTheDocument();
  holdSync = true;
  fireEvent.click(screen.getByRole("button", { name: "同步课表" }));
  await screen.findByText("正在同步课表");
  await waitFor(() => expect(syncUrls).toContain("/api/timetable/sync?term=2026-2027-1"));
  expect(screen.getByLabelText("学期")).toBeEnabled();
  expect(screen.getByRole("button", { name: "今天" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "下一周" }));
  await waitFor(() =>
    expect(screen.queryByText("操作系统")).not.toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole("button", { name: "上一周" }));
  expect(screen.getAllByText("操作系统").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("combobox", { name: "学期" }));
  fireEvent.click(screen.getByRole("option", { name: "2025-2026 · 第 2 学期" }));
  expect((await screen.findAllByText("历史课程")).length).toBeGreaterThan(0);
  holdSync = false;
  releaseSync?.();
  fireEvent.click(screen.getByRole('tab',{name:'周一'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'今天'})).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'今天'}));
  expect(screen.getByRole('tab',{name:'周二'})).toHaveAttribute('aria-selected','true');
});
