import { renderWithToast as render } from "../test-render";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ExamView } from "../../domain/exams.js";
import { ApiError, getExams, syncExams } from "../api";
import { runStartupCheck } from "../startup";
import { ExamsPage } from "./ExamsPage";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  getExams: vi.fn(),
  syncExams: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date("2026-12-28T09:00:00+08:00"));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.resetAllMocks();
});

const current = "2026-2027-1";
const previous = "2025-2026-2";
const cached: ExamView = {
  currentTerm: current,
  terms: [current, previous],
  termCode: current,
  checkedAt: "2026-12-01T09:00:00Z",
  exams: [{
    name: "操作系统",
    courseCode: "CS101",
    time: "2027-01-04(13:30-15:05)",
    location: "一教 301",
    campus: "本部",
    seat: "07",
  }],
};

it("keeps cached exams when an automatic update fails and reads new rooms after a retry", async () => {
  const updated = { ...cached, exams: cached.exams.map((exam) => ({ ...exam, location: "四教 102" })) };
  vi.mocked(getExams).mockResolvedValueOnce(cached).mockResolvedValue(updated);
  vi.mocked(syncExams).mockRejectedValueOnce(new ApiError("REMOTE_REQUEST_FAILED", "教务暂时不可达"));
  render(<ExamsPage />);

  expect(await screen.findByRole("alert")).toHaveTextContent("教务暂时不可达");
  expect(screen.getByText("操作系统")).toBeInTheDocument();
  expect(screen.getByText("2027-01-04 周一")).toBeInTheDocument();
  expect(screen.getByText("13:30-15:05")).toBeInTheDocument();
  expect(screen.getByText("一教 301")).toBeInTheDocument();
  expect(screen.getByText("本部")).toBeInTheDocument();
  expect(screen.getByText("07")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /查看考场/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("操作系统"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(syncExams).toHaveBeenCalledWith(undefined, { automatic: true });

  fireEvent.click(screen.getByRole("button", { name: "同步考试安排" }));
  expect(await screen.findByText("四教 102")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText("一教 301")).not.toBeInTheDocument();
  expect(syncExams).toHaveBeenLastCalledWith(undefined, { automatic: false });
});

it("ignores a late response after changing terms and keeps incomplete exam arrangements", async () => {
  let finish!: (data: ExamView) => void;
  const lateRead = new Promise<ExamView>((resolve) => { finish = resolve; });
  vi.mocked(getExams)
    .mockResolvedValueOnce(cached)
    .mockReturnValueOnce(lateRead)
    .mockResolvedValue({
      ...cached, termCode: previous,
      exams: cached.exams.map((exam) => ({ ...exam, name: "数据库原理", time: "", location: "", seat: "" })),
    });
  render(<ExamsPage />);
  await waitFor(() => expect(getExams).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: "同步考试安排" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText("学期"));
  fireEvent.click(screen.getByRole("option", { name: "2025–2026 · 春季" }));
  expect(await screen.findByText("数据库原理")).toBeInTheDocument();
  expect(syncExams).toHaveBeenLastCalledWith(previous, { automatic: true });
  await act(async () => { finish(cached); });
  expect(screen.queryByText("操作系统")).not.toBeInTheDocument();
  expect(screen.getByText("时间待定")).toBeInTheDocument();
  expect(screen.getByText("地点待定")).toBeInTheDocument();
  expect(screen.queryByText("座位号")).not.toBeInTheDocument();
});

it("distinguishes a checked term with no exams from one that has never synced", async () => {
  vi.mocked(getExams).mockResolvedValue({ ...cached, checkedAt: null, exams: [] });
  render(<ExamsPage />);
  expect(await screen.findByText("尚未同步该学期的考试安排")).toBeInTheDocument();
  vi.mocked(getExams).mockResolvedValue({ ...cached, exams: [] });
  fireEvent.click(screen.getByRole("button", { name: "同步考试安排" }));
  expect(await screen.findByText("该学期暂无考试安排")).toBeInTheDocument();
});

it("shows the cache immediately but waits for the startup login check before automatic sync", async () => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const startup = runStartupCheck({
    getSyncRuns: async () => { await gate; return []; },
    startSync: async () => ({ fetchedCount: 1 }),
  });
  vi.mocked(getExams).mockResolvedValue(cached);
  render(<ExamsPage />);
  expect(await screen.findByText("操作系统")).toBeInTheDocument();
  expect(syncExams).not.toHaveBeenCalled();
  await act(async () => { finish(); await startup; });
  expect(syncExams).toHaveBeenCalledOnce();
});

it("returns to the same current-term sync key after viewing an older term", async () => {
  vi.mocked(getExams).mockImplementation(async term => ({ ...cached, termCode: term ?? current }));
  render(<ExamsPage />);
  await waitFor(() => expect(syncExams).toHaveBeenCalledOnce());
  const select = screen.getByLabelText("学期");
  fireEvent.click(select);
  fireEvent.click(screen.getByRole("option", { name: "2025–2026 · 春季" }));
  await waitFor(() => expect(syncExams).toHaveBeenLastCalledWith(previous, { automatic: true }));
  fireEvent.click(select);
  fireEvent.click(screen.getByRole("option", { name: "2026–2027 · 秋季" }));
  await waitFor(() => expect(syncExams).toHaveBeenLastCalledWith(undefined, { automatic: true }));
});

it("只隐藏已结束的考试，不清除已同步的原始成绩和场次",async()=>{
  const expired={...cached.exams[0]!,time:"2026-12-28(07:00-09:00)"};
  const view={...cached,exams:[expired]};
  vi.mocked(getExams).mockResolvedValue(view);
  render(<ExamsPage/>);
  expect(await screen.findByText("暂无待参加的考试")).toBeVisible();
  expect(screen.queryByText(expired.name)).not.toBeInTheDocument();
  expect(screen.queryByText(expired.location)).not.toBeInTheDocument();
  expect(view.exams).toEqual([expired]);
});

it("preserves unrecognized time formats instead of inventing a date", async () => {
  const time = "第 18 周，具体时间由学院通知";
  vi.mocked(getExams).mockResolvedValue({
    ...cached,
    exams: cached.exams.map((exam) => ({ ...exam, time })),
  });
  render(<ExamsPage />);
  expect(await screen.findByText(time)).toBeInTheDocument();
});

it("waits until a background tab becomes visible to sync and does not poll on each focus", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.mocked(getExams).mockResolvedValue(cached);
  render(<ExamsPage />);
  expect(await screen.findByText("操作系统")).toBeInTheDocument();
  expect(syncExams).not.toHaveBeenCalled();

  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(syncExams).toHaveBeenCalledTimes(1));
  fireEvent(document, new Event("visibilitychange"));
  expect(syncExams).toHaveBeenCalledTimes(1);
});

it("重开时保留上次成功的场次，只有同步确认的空列表能替换它", async () => {
  vi.mocked(getExams).mockResolvedValueOnce(cached).mockResolvedValueOnce(cached);
  vi.mocked(syncExams).mockResolvedValue(undefined);
  const first = render(<ExamsPage />);
  await screen.findByText("操作系统");
  await waitFor(() => expect(getExams).toHaveBeenCalledTimes(2));
  first.unmount();
  sessionStorage.clear();
  vi.mocked(getExams).mockResolvedValueOnce({ ...cached, checkedAt: null, exams: [] })
    .mockResolvedValue({ ...cached, exams: [] });
  vi.mocked(syncExams).mockRejectedValueOnce(new Error("断网"));
  render(<ExamsPage />);
  await screen.findByRole("alert");
  expect(screen.getByText("操作系统")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "同步考试安排" }));
  expect(await screen.findByText("该学期暂无考试安排")).toBeVisible();
  expect(screen.queryByText("操作系统")).toBeNull();
});
