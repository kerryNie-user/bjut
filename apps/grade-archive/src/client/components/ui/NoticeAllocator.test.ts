import { describe, expect, it } from "vitest";
import { NoticeAllocator, type NoticeRequest } from "./NoticeAllocator";

describe("右上角通知", () => {
  const first = { id: 1, width: 168 },
    second = { id: 2, width: 150 },
    third = { id: 3, width: 162 },
    fourth = { id: 4, width: 132 };
  it("右边消失时左侧位置不变，新的通知可复用空位", () => {
    const layout = new NoticeAllocator();
    const before = layout.layout(750, [first, second, third]);
    expect(before.get(1)).toEqual({ right: 0, width: 168 });
    expect(before.get(2)?.right).toBe(180);
    expect(before.get(3)?.right).toBe(342);
    const after = layout.layout(750, [second, third, fourth]);
    expect(after.get(2)).toBe(before.get(2));
    expect(after.get(3)).toBe(before.get(3));
    expect(after.get(4)).toEqual({ right: 0, width: 132 });
  });
  it("中间空位可复用，释放相邻空位后可容纳更宽的通知", () => {
    const layout = new NoticeAllocator();
    const before = layout.layout(750, [first, second, third]);
    const after = layout.layout(750, [first, third, fourth]);
    expect(after.get(3)).toBe(before.get(3));
    expect(after.get(4)?.right).toBe(180);
    expect(layout.layout(750, [third, { id: 5, width: 320 }]).get(5)).toEqual({ right: 0, width: 320 });
  });
  it("始终预留左边的按钮和间距，文字能读才显示", () => {
    const layout = new NoticeAllocator();
    const before = layout.layout(352, [first, second, third]);
    expect(before.get(2)).toEqual({ right: 180, width: 120 });
    expect(before.has(3)).toBe(false);
    const after = layout.layout(352, [second, third]);
    expect(after.get(3)).toEqual({ right: 0, width: 162 });
    expect(after.get(2)).toBe(before.get(2));
  });
  it("切换到长标题时先挤短边上的文字，放不下才折叠，右边不动", () => {
    const layout = new NoticeAllocator();
    const items = [first, second, third];
    const wide = layout.layout(556, items);
    expect(wide.size).toBe(3);
    const medium = layout.layout(512, items);
    expect(medium.get(1)).toBe(wide.get(1));
    expect(medium.get(2)).toBe(wide.get(2));
    expect(medium.get(3)).toEqual({ right: 342, width: 118 });
    const narrow = layout.layout(505, items);
    expect(narrow.size).toBe(2);
    expect(layout.layout(556, items)).toEqual(wide);
    expect(layout.layout(0, items).size).toBe(0);
    expect(layout.layout(556, items)).toEqual(wide);
  });
  it("右边有空位时，缩短左侧消息仍保留其右边界", () => {
    const layout = new NoticeAllocator();
    layout.layout(500, [first, second]);
    expect(layout.layout(360, [second]).get(2)).toEqual({ right: 180, width: 128 });
    expect(layout.layout(360, [second, third]).get(3)?.right).toBe(0);
  });
  it("进度为提示让出可读的宽度，手机上折叠后可以恢复", () => {
    const layout = new NoticeAllocator();
    const task = { id: 0, width: 432, minWidth: 128, progress: true };
    const wide = layout.layout(800, [task, first]);
    expect(wide.get(1)).toEqual({ right: 444, width: 168 });
    const small = layout.layout(360, [task, first]);
    expect(small.get(0)).toEqual({ right: 0, width: 184 });
    expect(small.get(1)).toEqual({ right: 196, width: 112 });
    const phone = layout.layout(189, [task, first]);
    expect(phone.has(0)).toBe(false);
    expect(phone.get(1)).toEqual({ right: 0, width: 137 });
    expect(layout.layout(189, [task]).get(0)).toEqual({ right: 0, width: 137 });
    expect(layout.layout(800, [task, first])).toEqual(wide);
  });
  it("只为能看清的单条消息留位，避免一排无字的窄条", () => {
    const items = Array.from({ length: 80 }, (_, id) => ({ id, width: 380 }));
    const layout = new NoticeAllocator();
    for (const width of [180, 189, 149, 320, 410, 0, 830, 402]) {
      const active = [...layout.layout(width, items).values()];
      for (const slot of active) {
        expect(slot.width).toBeGreaterThanOrEqual(Math.min(width - 52, 112));
        expect(slot.right + slot.width).toBeLessThanOrEqual(width - 52);
      }
      if (width >= 124) expect(active.length).toBeGreaterThan(0);
    }
  });
  it("持续申请和释放不重叠，不挤走原有项目", () => {
    const allocator = new NoticeAllocator();
    let requests: NoticeRequest[] = [];
    let prev = allocator.layout(564, requests);
    for (let id = 1; id <= 120; id++) {
      requests = requests.filter((item) => (item.id + id) % 7 !== 0 && id - item.id < 10);
      requests.push({ id, width: 70 + ((id * 83) % 340) });
      const layout = allocator.layout(564, requests);
      const live = [...layout.values()].sort((a, b) => a.right - b.right);
      for (const [i, slot] of live.entries()) {
        expect(slot.right + slot.width).toBeLessThanOrEqual(564 - 52);
        if (i > 0) expect(slot.right).toBeGreaterThanOrEqual(live[i - 1]!.right + live[i - 1]!.width + 12);
      }
      for (const [key, slot] of layout) if (prev.has(key)) expect(slot).toBe(prev.get(key));
      prev = layout;
    }
  });
});
