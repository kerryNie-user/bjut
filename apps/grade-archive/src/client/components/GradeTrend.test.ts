import { expect, it } from "vitest";
import { trendTicks } from "./GradeTrend";

it("成绩与排名的整数坐标贴近实际范围，最高点留出上边距", () => {
  expect(trendTicks([91.22, 91.95, 91.89])).toEqual([91, 92]);
  expect(trendTicks([88, 90])).toEqual([87, 88, 89, 90, 91]);
  expect(trendTicks([3, 4, 5, 6], 1)).toEqual([2, 3, 4, 5, 6, 7]);
  expect(trendTicks([1], 1)).toEqual([1, 2]);
  expect(trendTicks([0])).toEqual([0, 1]);
  expect(trendTicks([88, 95])).toEqual([87, 90, 93, 96]);
  expect(trendTicks([0, 100]).at(-1)).toBeGreaterThanOrEqual(101);
});

it("所有跨度的刻度等距、无重复，且覆盖整个数据范围", () => {
  for (const floor of [0, 1]) {
    for (let span = 0; span <= 300; span++) {
      for (const min of [floor, 12.9, 80]) {
        const ticks = trendTicks([min, min + span], floor);
        const gaps = ticks.slice(1).map((value, i) => value - ticks[i]!);
        expect(new Set(gaps).size).toBe(1);
        expect(gaps[0]).toBeGreaterThan(0);
        expect(ticks[0]).toBeGreaterThanOrEqual(floor);
        expect(ticks[0]).toBeLessThanOrEqual(min);
        expect(ticks.at(-1)).toBeGreaterThan(min + span);
      }
    }
  }
});
