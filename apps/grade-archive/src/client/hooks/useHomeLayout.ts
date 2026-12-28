import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { clientStorage } from "../runtime";

const ids = ["grades", "today", "exams"] as const;
export const homeTitles = { grades: "成绩总览", today: "今日安排", exams: "近期考试" };
const schema = z
  .array(z.object({ id: z.enum(ids), visible: z.boolean() }))
  .length(ids.length)
  .refine((list) => new Set(list.map((row) => row.id)).size === ids.length);
export type HomeLayout = z.infer<typeof schema>;
export const defaultHome: HomeLayout = ids.map((id) => ({ id, visible: true }));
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
export function useHomeLayout() {
  const raw = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => {
    try {
      return raw ? schema.parse(JSON.parse(raw)) : defaultHome;
    } catch {
      return defaultHome;
    }
  }, [raw]);
}
export function setHomeLayout(layout: HomeLayout) {
  const value = JSON.stringify(schema.parse(layout));
  try {
    clientStorage().setItem(key, value);
    fallback = undefined;
  } catch {
    fallback = value;
  }
  window.dispatchEvent(new Event(event));
}
