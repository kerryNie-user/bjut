import { z } from "zod";
import { termCodeSchema } from "./timetable.js";

export const examSchema = z.object({
  name: z.string().trim().min(1),
  courseCode: z.string(),
  time: z.string(),
  location: z.string(),
  campus: z.string(),
  seat: z.string(),
});

export const examResultSchema = z.object({
  currentTerm: termCodeSchema,
  terms: z.array(termCodeSchema),
  termCode: termCodeSchema,
  exams: z.array(examSchema),
});

export const examViewSchema = examResultSchema.extend({
  currentTerm: termCodeSchema.nullable(),
  termCode: termCodeSchema.nullable(),
  checkedAt: z.iso.datetime().nullable(),
});

export type Exam = z.infer<typeof examSchema>;
export type ExamResult = z.infer<typeof examResultSchema>;
export type ExamView = z.infer<typeof examViewSchema>;
