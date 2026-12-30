import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { campusRequest } from "../api";
import { clearPageCache } from "../page-cache";
import { freeData, roomFreshMs, useClassrooms, weekData } from "./useClassrooms";

vi.mock("../api", () => ({ campusRequest: vi.fn() }));
const begin = vi.hoisted(() => vi.fn(() => vi.fn()));
vi.mock("../components/ui", () => ({ useToast: () => ({ begin }) }));

const query = { term: "2026-2027-1", date: "2026-12-30", campus: "1", first: 1, last: 2 };
const result = { rooms: [{ id: "a", name: "1教101", seats: 80, kind: "多媒体", building: "1教" }] };
const read = vi.mocked(campusRequest);
const mount = () => renderHook(() => useClassrooms(freeData, query));

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); read.mockReset(); });

it("请求未完成时切页再回来只查询一次，迟到的结果也进入缓存", async () => {
  let finish!: (value: typeof result) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const initial = mount();
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  initial.unmount();
  const second = mount();
  await act(async () => { finish(result); });
  await waitFor(() => expect(second.result.current.data).toEqual(result));
  expect(read).toHaveBeenCalledOnce();
  second.unmount();
  const cached = mount();
  expect(cached.result.current.busy).toBe(false);
  expect(cached.result.current.data).toEqual(result);
  expect(read).toHaveBeenCalledOnce();
});

it("五分钟后先显示旧结果，失败仍保留，手动刷新更新快照", async () => {
  read.mockResolvedValueOnce(result).mockRejectedValueOnce(new Error("断线")).mockResolvedValueOnce({ rooms: [] });
  const initial = mount();
  await waitFor(() => expect(initial.result.current.data).toEqual(result));
  const at = initial.result.current.at!;
  initial.unmount();
  vi.spyOn(Date, "now").mockReturnValue(at + roomFreshMs);
  const next = mount();
  expect(next.result.current.data).toEqual(result);
  await waitFor(() => expect(next.result.current.failed).toBe(true));
  expect(next.result.current.data).toEqual(result);
  act(() => next.result.current.reload());
  await waitFor(() => expect(next.result.current.data).toEqual({ rooms: [] }));
  expect(read).toHaveBeenCalledTimes(3);
});

it("换账号后原请求不能覆盖新账号相同时间的查询", async () => {
  let finish!: (value: typeof result) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({ rooms: [] });
  const key = JSON.stringify(query);
  const old = freeData.load(key);
  clearPageCache("academic");
  await freeData.load(key);
  finish(result);
  await old;
  expect(freeData.read(key)?.data).toEqual({ rooms: [] });
  expect(read).toHaveBeenCalledTimes(2);
});

it("教室或日期不匹配的占用表不覆盖原有快照", async () => {
  const key = JSON.stringify({ campus: "1", room: { id: "a", name: "1教101" }, date: "2026-12-28" });
  const week = { date: "2026-12-28", id: "a", days: [1, 0, null, 3, 12, 0, 0], available: [14, 15, null, 12, 3, 15, 15] };
  read.mockResolvedValueOnce(week)
    .mockResolvedValueOnce({ ...week, id: "b" })
    .mockResolvedValueOnce({ ...week, date: "2027-01-04" });
  const first = await weekData.load(key, true);
  expect(read.mock.calls[0]?.[1]).toMatchObject({ refresh: true });
  await expect(weekData.load(key)).rejects.toThrow("教室或日期与查询不符");
  await expect(weekData.load(key)).rejects.toThrow("教室或日期与查询不符");
  expect(weekData.read(key)).toEqual(first);
});
