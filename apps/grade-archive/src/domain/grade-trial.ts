import { z } from "zod";
import type { Course } from "./course.js";

export const trialDraftSchema = z.object({
  plans: z.array(z.object({
    id: z.string().regex(/^plan-[\w-]+$/),
    name: z.string().trim().min(1).max(120),
    termCode: z.string().min(1).max(50),
    credits: z.number().positive().max(100),
  })).max(500),
  scores: z.record(z.string().max(256), z.number().min(0).max(100).nullable()),
});
export type TrialDraft = z.infer<typeof trialDraftSchema>;
export type TrialCourse = Pick<Course, "id" | "name" | "credits" | "termCode" | "scoreNumeric">;

function normalized(name: string) {
  return name.normalize("NFKC").replace(/\s/g, "").replace(/(?<=[\u4e00-\u9fff])[IVX]+$/, "");
}

export function trialRows(courses: TrialCourse[], plans: TrialDraft["plans"]): TrialCourse[] {
  const extras = plans.filter(plan => !courses.some(course =>
    course.termCode === plan.termCode && (course.name === plan.name ||
      (course.credits === plan.credits && normalized(course.name) === normalized(plan.name)))));
  return [...extras.map(plan => ({ ...plan, scoreNumeric: null })), ...courses];
}

export function trialTotals(rows: TrialCourse[], scores: TrialDraft["scores"]) {
  let points = 0;
  let credits = 0;
  for (const row of rows) {
    const score = Object.hasOwn(scores, row.id) ? scores[row.id] : row.scoreNumeric;
    if (score == null) continue;
    points += score * row.credits;
    credits += row.credits;
  }
  return { credits, average: credits ? points / credits : null };
}
