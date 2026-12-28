import { clientStorage } from "../runtime";
import { useState } from 'react';
import type { ZodType } from 'zod';

// Callers remount when the account or course changes. Write immediately, including before reload.
export function useStoredValue<T>(key: string | undefined, schema: ZodType<T>, fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = key && clientStorage().getItem(key);
      if (saved) return schema.parse(JSON.parse(saved));
    } catch { /* A stale preference must not break the page. */ }
    return fallback;
  });
  function update(next: T) {
    setValue(next);
    try {
      if (key) clientStorage().setItem(key, JSON.stringify(next));
    } catch { /* In private mode keep the state for this visit. */ }
  }
  return [value, update] as const;
}
