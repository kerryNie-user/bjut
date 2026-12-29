import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { clientStorage } from "../runtime";

const ids = ["grades", "today", "exams"] as const;
export const homeTitles = { grades: "成绩总览", today: "今日安排", exams: "近期考试" };
const schema = z
  .array(z.object({ id: z.enum(ids), visible: z.boolean() }))
  .length(ids.length)
  .refine((list) => new Set(list.map((row) => row.id)).size === ids.length);
type HomeLayout = z.infer<typeof schema>;
const defaultHome: HomeLayout = ids.map((id) => ({ id, visible: true }));
const key = "bjut:home-layout";
let fallback: string | undefined;
const event = "bjut:layout";
function read() {
  if (fallback) return fallback;
  try {
    return clientStorage().getItem(key);
  } catch {
    return null;
  }
}
function subscribe(callback: () => void) {
  const update = (e: StorageEvent) => {
    if (!e.key || e.key === key) callback();
  };
  window.addEventListener("storage", update);
  window.addEventListener(event, callback);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(event, callback);
  };
}
// Earlier versions stored a custom order. Keep each visibility choice by ID.
function modules(raw: string | null | undefined): HomeLayout {
  if (!raw) return defaultHome;
  try {
    const saved = schema.parse(JSON.parse(raw));
    return ids.map(id => saved.find(row => row.id === id)!);
  } catch {
    return defaultHome;
  }
}

export function useHomeLayout() {
  const raw = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => modules(raw), [raw]);
}

export function setHomeVisibility(id: (typeof ids)[number], visible: boolean) {
  const value = JSON.stringify(modules(read()).map(row => row.id === id ? { id, visible } : row));
  try {
    clientStorage().setItem(key, value);
    fallback = undefined;
  } catch {
    fallback = value;
  }
  window.dispatchEvent(new Event(event));
}
