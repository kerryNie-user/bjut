import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useExamMarks } from "./useExamMarks";

const profile = vi.hoisted(() => ({ libraryId: "first" }));
vi.mock("./useLearningStatus", () => ({ useOptionalLearningStatus: () => ({ status: profile }) }));

const key = "bjut:duplicate-exams:first:term";
const entry = { quiz: "课程 2027-01-02 08:00" };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  profile.libraryId = "first";
});

it("沿用旧标记，撤销后通知同页的首页和考试列表，跨标签变动也立即生效", () => {
  localStorage.setItem(key, JSON.stringify(entry));
  const exam = renderHook(() => useExamMarks("term"));
  const home = renderHook(() => useExamMarks("term"));
  expect(home.result.current[0]).toEqual(entry);
  act(() => exam.result.current[1]({}));
  expect(home.result.current[0]).toEqual({});
  act(() => {
    localStorage.setItem(key, JSON.stringify(entry));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect(home.result.current[0]).toEqual(entry);
  expect(exam.result.current[0]).toEqual(entry);
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage"));
  });
  expect(home.result.current[0]).toEqual({});
});

it("跨学期、跨资料库不串用标记，损坏的旧值不隐藏考试", () => {
  localStorage.setItem(key, "[null]");
  const { result, rerender } = renderHook((term: string) => useExamMarks(term), { initialProps: "term" });
  expect(result.current[0]).toEqual({});
  act(() => result.current[1](entry));
  rerender("next");
  expect(result.current[0]).toEqual({});
  profile.libraryId = "second";
  rerender("term");
  expect(result.current[0]).toEqual({});
  profile.libraryId = "first";
  rerender("term");
  expect(result.current[0]).toEqual(entry);
});

it("没有浏览器存储写权限时，仍在这一页内跨路由同步和撤销", () => {
  const failed = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(); });
  const first = renderHook(() => useExamMarks("term"));
  act(() => first.result.current[1](entry));
  first.unmount();
  const next = renderHook(() => useExamMarks("term"));
  expect(next.result.current[0]).toEqual(entry);
  failed.mockRestore();
  act(() => next.result.current[1]({}));
  expect(next.result.current[0]).toEqual({});
});
