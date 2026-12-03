import { getSyncRuns, startSync, type SyncRunDto } from "./api";
import { authenticationNeedsAttention, AUTOMATIC_SYNC_INTERVAL, beginAutomaticAcademicSync, finishAutomaticAcademicSync, pauseAutomaticAcademicSync } from "./academic-sync-policy";

export const APP_REFRESH_EVENT = "bjut:refresh";

interface StartupDependencies {
  readonly startSync: () => Promise<{ readonly fetchedCount: number }>;
  readonly getSyncRuns: () => Promise<readonly SyncRunDto[]>;
}

const defaults: StartupDependencies = { startSync, getSyncRuns };

export async function runStartupCheck(dependencies: StartupDependencies = defaults) {
  // Opening the app must not change system networking or request administrator access.
  // Network recovery remains an explicit action in the network page.
  const latest = (await dependencies.getSyncRuns())[0];
  if (latest) {
    if (authenticationNeedsAttention(latest.errorCode)) {
      pauseAutomaticAcademicSync({ code: latest.errorCode });
      return null;
    }
    const value = latest.finishedAt ?? latest.startedAt;
    const timestamp = Date.parse(value.includes("T") ? value : value.replace(" ", "T") + "Z");
    if (Date.now() - timestamp < AUTOMATIC_SYNC_INTERVAL) return null;
  }
  if (!beginAutomaticAcademicSync("grades")) return null;
  try { return await dependencies.startSync(); }
  catch (error) { pauseAutomaticAcademicSync(error); throw error; }
  finally { finishAutomaticAcademicSync(); }
}
