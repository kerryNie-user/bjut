import { clientStorage, storageKeys } from "./runtime";
const blockedKey = "bjut:academic-auto-blocked";
const attemptPrefix = "bjut:academic-auto-attempt:";
const recentAttempts = new Map<string, number>();
let blocked = false;
let automaticInFlight = false;
export const AUTOMATIC_SYNC_INTERVAL = 5 * 60_000;

export function authenticationNeedsAttention(code: string | null | undefined): boolean {
  return code === "AUTHENTICATION_FAILED" || code === "MISSING_CREDENTIALS";
}

export function pauseAutomaticAcademicSync(error: unknown): void {
  if (!authenticationNeedsAttention((error as { code?: string } | null)?.code)) return;
  blocked = true;
  try { clientStorage("sessionStorage").setItem(blockedKey, "1"); } catch { /* Storage is optional. */ }
}

export function resumeAutomaticAcademicSync(): void {
  blocked = false;
  try { clientStorage("sessionStorage").removeItem(blockedKey); } catch { /* Storage is optional. */ }
}

export function resetAutomaticAcademicSync(): void {
  resumeAutomaticAcademicSync();
  recentAttempts.clear();
  try {
    for (const key of storageKeys(clientStorage("sessionStorage"))) if (key.startsWith(attemptPrefix)) clientStorage("sessionStorage").removeItem(key);
  } catch { /* Storage is optional. */ }
}

export function forgetAutomaticAttempt(scope: string): void {
  recentAttempts.delete(scope);
  try { clientStorage("sessionStorage").removeItem(attemptPrefix + scope); } catch { /* Storage is optional. */ }
}

export function finishAutomaticAcademicSync(): void {
  automaticInFlight = false;
}

// Persist only retry metadata across full-page navigation, never account data.
export function beginAutomaticAcademicSync(scope: string, now = Date.now()): boolean {
  let previous = recentAttempts.get(scope);
  let paused = blocked;
  try {
    paused ||= clientStorage("sessionStorage").getItem(blockedKey) === "1";
    const value = clientStorage("sessionStorage").getItem(attemptPrefix + scope);
    if (value !== null && Number.isFinite(Number(value))) previous = Number(value);
  } catch { /* Keep the in-memory guard when browser storage is unavailable. */ }
  if (automaticInFlight || paused || (previous !== undefined && now - previous < AUTOMATIC_SYNC_INTERVAL)) return false;
  automaticInFlight = true;
  recentAttempts.set(scope, now);
  try { clientStorage("sessionStorage").setItem(attemptPrefix + scope, String(now)); } catch { /* Storage is optional. */ }
  return true;
}
