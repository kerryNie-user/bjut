import { expect, it, vi } from "vitest";
import { APP_REFRESH_EVENT, onRefresh, syncMessage } from "./startup";
const report = {
  id: "run",
  running: true,
  current: "课表",
  completed: 1,
  total: 3,
  failed: [],
  attention: false,
  finished: 0,
};

it("同步进度与结果区分成功、等待重试和重新认证", () => {
  expect(syncMessage(report)).toMatchObject({ kind: "loading", message: "正在同步课表 · 1/3" });
  const done = { ...report, running: false, completed: 3 };
  expect(syncMessage(done).kind).toBe("success");
  expect(syncMessage({ ...done, failed: ["排名"], rankingsDenied: true }).message).toBe("教务暂未授权查询排名，1 小时后重试");
  const partial = { ...done, failed: ["课表"] };
  expect(syncMessage(partial)).toEqual({ kind: "error", message: "课表未同步，1 小时后重试" });
  expect(syncMessage({ ...partial, attention: true }).message).toContain("重新验证");
});

it("只刷新刚刚更新的数据，账号变化单独处理", () => {
  const exams = vi.fn(),
    rooms = vi.fn(),
    settings = vi.fn();
  const release = [onRefresh("Exams", exams), onRefresh("Rooms", rooms, true), onRefresh(null, settings)];
  try {
    window.dispatchEvent(new CustomEvent(APP_REFRESH_EVENT, { detail: { updated: ["Rooms"] } }));
    expect(rooms).toHaveBeenCalledOnce();
    expect(settings).not.toHaveBeenCalled();
    expect(exams).not.toHaveBeenCalled();
    window.dispatchEvent(new Event(APP_REFRESH_EVENT));
    expect(rooms).toHaveBeenCalledOnce();
    expect(settings).toHaveBeenCalledOnce();
    expect(exams).toHaveBeenCalledOnce();
  } finally {
    release.forEach((stop) => stop());
  }
});


it("同批成绩与排名只更新一次总览，后续可只重试排名", () => {
  const refresh = vi.fn();
  const stop = onRefresh(["Grades", "Rankings"], refresh);
  try {
    for (const updated of [["Grades", "Rankings"], ["Mail"], ["Rankings"]]) {
      window.dispatchEvent(new CustomEvent(APP_REFRESH_EVENT, { detail: { updated } }));
    }
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});
