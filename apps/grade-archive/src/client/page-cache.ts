import type { ZodType } from "zod";

const prefix = "bjut:page:v1:";
type Group = "academic" | "learning";
const generationKey = (group: Group) => prefix + group + ":generation";

function generation(group: Group) {
  try { return localStorage.getItem(generationKey(group)) ?? ""; }
  catch { return ""; }
}

// Only a change of account invalidates its snapshots. Private tabs may have no storage.
export function clearPageCache(group: Group) {
  const marker = generationKey(group);
  try {
    localStorage.setItem(marker, String(Date.now()));
  } catch { /* Still remove the old account's data if storage is full. */ }
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[name];
      for (const key of Object.keys(storage)) {
        if (key !== marker && key.startsWith(prefix + group + ":")) storage.removeItem(key);
      }
    } catch { /* Storage is optional. */ }
  }
}

export function pageCache<T>(name: string, schema: ZodType<T>, group: Group = "academic") {
  const key = (part: string) => prefix + group + ":" + name + ":" + part;

  // Validate before replacing the last good value. A rejected write leaves it intact.
  function write(value: T, part = "") {
    const parsed = schema.safeParse(value);
    if (!parsed.success) return;
    const storageKey = key(part);
    const raw = JSON.stringify({ generation: generation(group), data: parsed.data });
    try {
      if (localStorage.getItem(storageKey) !== raw) localStorage.setItem(storageKey, raw);
    } catch {
      try { sessionStorage.setItem(storageKey, raw); } catch { /* Both stores unavailable. */ }
      return;
    }
    try { sessionStorage.removeItem(storageKey); } catch { /* No tab storage. */ }
  }

  return {
    read(part = ""): T | null {
      const storageKey = key(part);
      for (const store of ["localStorage", "sessionStorage"] as const) {
        try {
          const raw = window[store].getItem(storageKey);
          if (!raw) continue;
          const entry = JSON.parse(raw);
          if (entry.generation !== generation(group)) continue;
          const data = schema.parse(entry.data);
          // Promote a snapshot created by the previous per-tab version on its first use.
          if (store === "sessionStorage") write(data, part);
          return data;
        } catch { /* An invalid snapshot never blocks a fresh request. */ }
      }
      return null;
    },
    write,
    remove(part = "") {
      for (const store of ["localStorage", "sessionStorage"] as const) {
        try { window[store].removeItem(key(part)); } catch { /* Storage disabled. */ }
      }
    },
  };
}

export type PageCache<T> = ReturnType<typeof pageCache<T>>;
