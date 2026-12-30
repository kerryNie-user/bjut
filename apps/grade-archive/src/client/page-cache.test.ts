import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { clearPageCache, onCampusLoginChange, pageCache } from "./page-cache";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("跨浏览器会话长期保留每个学期的有效值，切换账号只清除对应数据", () => {
  vi.useFakeTimers();
  const schema = z.object({ value: z.number() });
  const data = pageCache("courses", schema);
  const learning = pageCache("library", schema, "learning");
  const entry = { value: 1, password: "never-store-this" };
  data.write(entry, "a");
  data.write({ value: 2 }, "b");
  learning.write({ value: 3 });
  sessionStorage.clear();
  vi.advanceTimersByTime(365 * 24 * 3600_000);
  expect(pageCache("courses", schema).read("a")).toEqual({ value: 1 });
  expect(data.read("b")).toEqual({ value: 2 });
  expect(JSON.stringify(localStorage)).not.toContain("never-store-this");
  clearPageCache("academic");
  expect(data.read("b")).toBeNull();
  expect(learning.read()).toEqual({ value: 3 });
});

it("升级后承接原来标签页的数据，错误响应不覆盖，零值也能更新", () => {
  const key = "bjut:page:v1:academic:score:";
  sessionStorage.setItem(key, JSON.stringify({ savedAt: 1, generation: "", data: 83 }));
  const score = pageCache("score", z.number());
  expect(score.read()).toBe(83);
  sessionStorage.clear();
  score.write(NaN);
  expect(score.read()).toBe(83);
  score.write(0);
  expect(score.read()).toBe(0);
  score.remove();
  expect(score.read()).toBeNull();
});

it("缓存损坏或浏览器不允许写入时可以正常退回网络请求", () => {
  const data = pageCache("x", z.number());
  for (const store of ["localStorage", "sessionStorage"]) {
    vi.stubGlobal(store, { getItem: () => "{", setItem: () => { throw new Error("full"); } });
  }
  expect(data.read()).toBeNull();
  expect(() => data.write(0)).not.toThrow();
});

it("各服务单独清理缓存，只响应相应账号的本地或跨标签页变更", () => {
  const mail = pageCache("mail", z.number(), "my");
  const billing = pageCache("billing", z.number(), "network");
  const changes = vi.fn();
  const stop = onCampusLoginChange(changes);
  mail.write(1);
  billing.write(2);
  clearPageCache("academic");
  expect(mail.read()).toBe(1);
  clearPageCache("my");
  expect(mail.read()).toBeNull();
  expect(billing.read()).toBe(2);
  window.dispatchEvent(new CustomEvent("bjut:service-changed", { detail: "my" }));
  window.dispatchEvent(new StorageEvent("storage", { key: "bjut:page:v1:network:generation" }));
  stop();
  window.dispatchEvent(new StorageEvent("storage", { key: "bjut:page:v1:my:generation" }));
  expect(changes.mock.calls).toEqual([["my", false], ["network", true]]);
});
