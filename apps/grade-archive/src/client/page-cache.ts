import { clientStorage, example, storageKeys } from "./runtime";
import type { ZodType } from "zod";

const prefix = "bjut:page:v1:";
type Group = "academic" | "learning" | "my" | "network";
const generationKey = (group: Group) => prefix + group + ":generation";

type CampusService = "my" | "network";

export function onCampusLoginChange(listener: (service: CampusService, external: boolean) => void) {
  const local = (event: Event) => listener((event as CustomEvent<CampusService>).detail, false);
  const remote = (event: StorageEvent) => {
    if (example) return;
    for (const service of ["my", "network"] as const) {
      if (event.key === generationKey(service)) listener(service, true);
    }
  };
  window.addEventListener("bjut:service-changed", local);
  window.addEventListener("storage", remote);
  return () => {
    window.removeEventListener("bjut:service-changed", local);
    window.removeEventListener("storage", remote);
  };
}

export function generation(group: Group) {
  try { return clientStorage().getItem(generationKey(group)) ?? ""; }
  catch { return ""; }
}

export function academicGeneration() {
  return generation("academic");
}

// Only a change of account invalidates its snapshots. Private tabs may have no storage.
export function clearPageCache(group: Group) {
  const marker = generationKey(group);
  try {
    clientStorage().setItem(marker, String(Date.now()) + "-" + Math.random().toString(36).slice(2));
  } catch { /* Still remove the old account's data if storage is full. */ }
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = clientStorage(name);
      for (const key of storageKeys(storage)) {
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
      if (clientStorage().getItem(storageKey) !== raw) clientStorage().setItem(storageKey, raw);
    } catch {
      try { clientStorage("sessionStorage").setItem(storageKey, raw); } catch { /* Both stores unavailable. */ }
      return;
    }
    try { clientStorage("sessionStorage").removeItem(storageKey); } catch { /* No tab storage. */ }
  }

  return {
    generation: () => generation(group),
    read(part = ""): T | null {
      const storageKey = key(part);
      for (const store of ["localStorage", "sessionStorage"] as const) {
        try {
          const raw = clientStorage(store).getItem(storageKey);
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
        try { clientStorage(store).removeItem(key(part)); } catch { /* Storage disabled. */ }
      }
    },
  };
}

export type PageCache<T> = ReturnType<typeof pageCache<T>>;
