import { expect, it } from "vitest";
import { trendTicks } from "./GradeTrend";

it("成绩与排名的整数坐标贴近实际范围，最高点留出上边距", () => {
  expect(trendTicks([91.22, 91.95, 91.89])).toEqual([91, 92]);
  expect(trendTicks([88, 90])).toEqual([87, 88, 89, 90, 91]);
  expect(trendTicks([3, 4, 5, 6], 1)).toEqual([2, 3, 4, 5, 6, 7]);
  expect(trendTicks([1], 1)).toEqual([1, 2]);
  expect(trendTicks([0])).toEqual([0, 1]);
  expect(trendTicks([0, 100]).at(-1)).toBe(101);
});
