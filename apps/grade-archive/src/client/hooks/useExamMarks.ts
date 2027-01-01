import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { clientStorage } from "../runtime";
import { useOptionalLearningStatus } from "./useLearningStatus";

const schema = z.record(z.string(), z.string());
const changed = "bjut:exam-marks";
const fallback = new Map<string, string>();

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(changed, update);
  };
}

// Retain the existing per-learning-library, per-term key and stored labels.
export function useExamMarks(termCode?: string | null) {
  const libraryId = useOptionalLearningStatus()?.status?.libraryId;
  const key = "bjut:duplicate-exams:" + (libraryId ?? "") + ":" + termCode;
  function read() {
    try {
      return fallback.get(key) ?? clientStorage().getItem(key);
    } catch {
      return fallback.get(key) ?? null;
    }
  }
  const raw = useSyncExternalStore(subscribe, read, read);
  const marks = useMemo(() => {
    try { return schema.parse(JSON.parse(raw ?? "{}")); }
    catch { return {} as Record<string, string>; }
  }, [raw]);
  function save(next: Record<string, string>) {
    const value = JSON.stringify(next);
    try {
      clientStorage().setItem(key, value);
      fallback.delete(key);
    } catch {
      fallback.set(key, value);
    }
    window.dispatchEvent(new Event(changed));
  }
  return [marks, save] as const;
}
