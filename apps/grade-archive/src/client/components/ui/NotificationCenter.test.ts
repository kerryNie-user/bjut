import { expect, it } from "vitest";
import { NotificationCenter } from "./NotificationCenter";

it("自动读取不占通知栏，后台成功不弹窗，失败只提示一次", () => {
  const center = new NotificationCenter();
  const first = center.begin("settings", "正在读取设置", false);
  expect(center.snapshot()).toHaveLength(0);
  first("设置已更新");
  expect(center.snapshot()).toHaveLength(0);
  const next = center.begin("settings", "正在读取设置", false);
  next({kind: "error", message: "保存的设置无法读取"});
  next();
  expect(center.snapshot()).toMatchObject([{kind: "error", message: "保存的设置无法读取"}]);
});

it("后到的后台失败不能覆盖手动操作的结果", () => {
  const center = new NotificationCenter();
  const stale = center.begin("rooms", "读取缓存", false);
  const refresh = center.begin("rooms", "正在查询空教室");
  expect(center.snapshot()).toMatchObject([{kind: "loading"}]);
  refresh("查到 2 间空教室");
  stale({kind: "error", message: "旧查询失败"});
  expect(center.snapshot()).toMatchObject([{kind: "success", message: "查到 2 间空教室"}]);
});
