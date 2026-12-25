import { expect, it } from "vitest";
import { trialRows, trialTotals, trialDraftSchema } from "./grade-trial.js";

const termCode = "2026-2027-1";
const existing = { id: "a", name: "原理", termCode, credits: 2, scoreNumeric: 90 };
const plan = { id: "plan-1", name: "编译", termCode, credits: 3 };
it("空白完全排除，零分计入，改分只替换该门成绩", () => {
  const rows = trialRows([existing], [plan]);
  expect(trialTotals(rows, {})).toEqual({ credits: 2, average: 90 });
  expect(trialTotals(rows, { [plan.id]: 0 })).toEqual({ credits: 5, average: 36 });
  expect(trialTotals(rows, { a: 85, [plan.id]: 100 })).toEqual({ credits: 5, average: 94 });
  expect(trialTotals(rows, { a: null })).toEqual({ credits: 0, average: null });
  expect(trialDraftSchema.safeParse({ plans: [], scores: { a: 101 } }).success).toBe(false);
});
it("教务出分后同学期同名计划不再重复计分", () => {
  const rows = trialRows([{ ...existing, name: "编译Ⅱ", credits: 3 }], [plan]);
  expect(trialTotals(rows, { [plan.id]: 100 })).toEqual({ credits: 3, average: 90 });
});
