import { useCallback, useState } from "react";
import type { ExamView } from "../../domain/exams";
import type { TimetableView } from "../../domain/timetable";
import type { PageCache } from "../page-cache";

// Keep the API's current-term result separate from explicitly requested terms.
export function useTermData<T extends ExamView | TimetableView>(cache: PageCache<T>, initialTerm?: string) {
  const [data, setData] = useState<T | null>(() => {
    const saved = cache.read(initialTerm);
    if (saved || !initialTerm) return saved;
    const current = cache.read();
    if (!current) return null;
    return ("snapshot" in current ? current.snapshot?.term.code : current.termCode) === initialTerm
      ? current
      : null;
  });
  const select = useCallback((term?: string) => setData(cache.read(term)), [cache]);
  const accept = useCallback(
    (value: T, term?: string) => {
      // A local read before the first successful sync can still be empty.
      // A checked term with zero exams or lessons is a valid replacement.
      if ("snapshot" in value ? !value.snapshot : !value.checkedAt) {
        const previous = cache.read(term);
        if (
          previous &&
          (term || !value.currentTerm || value.currentTerm === previous.currentTerm) &&
          ("snapshot" in previous ? previous.snapshot : previous.checkedAt)
        )
          return;
      }
      cache.write(value, term);
      if ("snapshot" in value && value.snapshot) {
        const code = value.snapshot.term.code;
        if (term !== code) cache.write(value, code);
        if (term && value.currentTerm === code) cache.write(value);
      }
      if ("exams" in value && value.termCode && value.checkedAt) {
        if (term !== value.termCode) cache.write(value, value.termCode);
        if (term && value.currentTerm === value.termCode) cache.write(value);
      }
      setData(value);
    },
    [cache],
  );
  return { data, select, accept };
}
