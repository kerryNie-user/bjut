import type { ExamEvent } from "../domain/agenda";
import { example } from "./runtime";

export function taskHref(kind: "work" | "exam", id: string) {
  return example
    ? kind === "work"
      ? "https://mooc1-api.chaoxing.com/work/stu-work"
      : "https://mooc1-api.chaoxing.com/exam-ans/exam/phone/examcode"
    : "/api/learning/tasks/" + kind + "/" + id;
}

export function examHref(e: ExamEvent) {
  return e.source === "教务"
    ? "/exams?" + new URLSearchParams({ course: e.title, ...(e.termCode ? { term: e.termCode } : {}) })
    : taskHref("exam", e.task.id);
}
