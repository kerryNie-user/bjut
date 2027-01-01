import type { EnrollmentAction } from "../domain/enrollment";
import { ApiError, campusRequest, mutate, mutationResponse, request, responsePayload } from "./local-api";
export { ApiError, campusRequest } from "./local-api";
import { SYNC_EVENT } from "./startup";
import { clearPageCache, pageCache } from "./page-cache";
import { trialDraftSchema, type TrialDraft } from "../domain/grade-trial";
import { rankingHistorySchema } from "../domain/grade-rankings";
import { type OutgoingMail, inboxSchema, mailMessageSchema, mailOverviewSchema, networkBillingSchema } from "../domain/campus.js";
import { z } from "zod";
import { beginAutomaticAcademicSync, finishAutomaticAcademicSync, forgetAutomaticAttempt, pauseAutomaticAcademicSync, resetAutomaticAcademicSync, resumeAutomaticAcademicSync } from "./academic-sync-policy";
import { timetableViewSchema } from '../domain/timetable.js';
import { examViewSchema } from "../domain/exams.js";

const inclusionSchema = z.enum(["included", "excluded", "pending"]);
const courseSchema = z.object({
  id: z.string(),
  externalId: z.string().nullable(),
  courseCode: z.string().nullable(),
  name: z.string(),
  termCode: z.string(),
  termName: z.string(),
  scoreNumeric: z.number().nullable(),
  scoreText: z.string().nullable(),
  credits: z.number(),
  category: z.string().nullable(),
  inclusionStatus: inclusionSchema,
  inclusionSource: z.enum(["manual", "rule"]),
  source: z.enum(["excel", "csv", "jwgl"]),
});
const semesterSchema = z.object({
  termCode: z.string(),
  termName: z.string(),
  weightedAverage: z.number().nullable(),
  includedCredits: z.number(),
  weightedPoints: z.number(),
  pendingCount: z.number(),
  completedCourseCount: z.number(),
  totalCourseCount: z.number(),
});
const dashboardSchema = z.object({
  weightedOnly: z.boolean(),
  weightedAverage: z.number().nullable(),
  includedCredits: z.number(),
  weightedPoints: z.number(),
  pendingCount: z.number(),
  completedCourseCount: z.number(),
  totalCourseCount: z.number(),
  semesters: z.array(semesterSchema),
  rankings: rankingHistorySchema.nullish(),
});
const loginStatus = z.object({
  username: z.string(), hasPassword: z.boolean(), unavailable: z.boolean().optional(),
  migrationPending: z.boolean().optional(),
});
export type CampusService = "my" | "network";
const settingsSchema = z.object({
  accounts: z.object({ my: loginStatus, network: loginStatus }).optional(),
  username: z.string(),
  hasPassword: z.boolean(),
  syncTime: z.string(),
  baseUrl: z.string(),
  weightedOnly: z.boolean(),
  localDomain: z.string(),
});
const restartResultSchema = z.object({
  localDomain: z.string(),
  url: z.url(),
});
const syncRunSchema = z.object({
  rankingsIncomplete: z.boolean().optional(),
  rankingsDenied: z.boolean().optional(),
  id: z.number(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  fetchedCount: z.number(),
  insertedCount: z.number(),
  updatedCount: z.number(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
const networkStateSchema = z.enum(["online", "captive", "unknown"]);
const networkEnvironmentSchema = z.enum(["campus", "dorm", "unknown"]);
export const networkStatusSchema = z.object({
  pause: z.object({
    scope: z.enum(["campus", "dorm", "all"]),
    until: z.number().nullable(),
  }).nullable().optional(),
  trafficMonitor: z.object({
    threshold: z.number(),
    unavailable: z.boolean(),
    seconds: z.number().optional(),
    mib: z.number().optional(),
    alert: z.object({ at: z.string(), mib: z.number(), seconds: z.number() }).optional(),
  }).optional(),
  errorCode: z.string().optional(),
  lastLoginCode: z.string().nullish(),
  configured: z.boolean(),
  state: networkStateSchema,
  environment: networkEnvironmentSchema,
  ssid: z.string().min(1).nullable(),
  ssidStatus: z.enum(["available", "restricted", "disconnected", "unavailable"]).optional(),
  wifiConnected: z.boolean().nullable().optional(),
  portalUrl: z.string().nullable().optional(),
  verification: z.enum(["portal", "internet", "unknown"]).optional(),
  checking: z.boolean().optional(),
  error: z.string().optional(),
  authenticating: z.boolean().optional(),
  lastLoginError: z.string().optional(),
  monitorError: z.string().optional(),
});
const networkLoginSchema = z.object({
  success: z.boolean(),
  state: networkStateSchema,
  environment: networkEnvironmentSchema,
  message: z.string(),
  code: z.string().optional(),
});

export type InclusionStatus = z.infer<typeof inclusionSchema>;
export type SettingsDto = z.infer<typeof settingsSchema>;
export type NetworkStatus = z.infer<typeof networkStatusSchema> & { cached?: boolean };
export type NetworkLoginResult = z.infer<typeof networkLoginSchema>;
export type SyncRunDto = z.infer<typeof syncRunSchema>;

export const getDashboard = (signal?: AbortSignal) =>
  request("/api/dashboard", dashboardSchema, { signal: signal ?? null });
export const getCourses = (signal?: AbortSignal) =>
  request("/api/courses", z.array(courseSchema), { signal: signal ?? null });
const trialSchema = z.object({ owner: z.string(), courses: z.array(courseSchema), draft: trialDraftSchema });
// Cache only the mailbox index. Even previews may contain private message text.
const mailIndex = mailOverviewSchema.extend({
  mailboxes: z.array(mailOverviewSchema.shape.mailboxes.element.omit({ contactBook: true }).extend({
    inbox: inboxSchema.extend({
      messages: z.array(inboxSchema.shape.messages.element.omit({ summary: true, to: true, cc: true, replyTo: true }))
        .transform(rows => rows.filter(row => !row.pageStart)),
    }).optional(),
  })),
});

export const snapshots = {
  dashboard: pageCache("dashboard", dashboardSchema),
  courses: pageCache("courses", z.array(courseSchema)),
  trial: pageCache("trial", trialSchema),
  settings: pageCache("settings", settingsSchema),
  timetable: pageCache("timetable", timetableViewSchema),
  exams: pageCache("exams", examViewSchema),
  mail: pageCache("mail", mailIndex, "my"),
  billing: pageCache("billing", networkBillingSchema, "network"),
  network: pageCache("network", networkStatusSchema.omit({
    portalUrl: true, lastLoginError: true, lastLoginCode: true, error: true,
    errorCode: true, monitorError: true, authenticating: true, trafficMonitor: true,
  }).extend({trafficMonitor: z.object({threshold:z.number(), unavailable:z.boolean()}).optional()}), "network"),
  syncStatus: pageCache("sync-status", syncRunSchema.shape.status),
};

let trialWrite = Promise.resolve();
export const getGradeTrial = async (signal?: AbortSignal) => {
  await trialWrite;
  return request("/api/grade-trial", trialSchema, { signal: signal ?? null });
};
export function saveGradeTrial(owner: string, draft: TrialDraft) {
  const write = trialWrite.then(() => mutate("/api/grade-trial", {
    method: "PUT", headers: { "content-type": "application/json" },
    keepalive: true, body: JSON.stringify({ owner, draft }),
  }));
  trialWrite = write.then(() => {
    const previous = snapshots.trial.read();
    if (previous?.owner === owner) snapshots.trial.write({ ...previous, draft });
  }).catch(() => {});
  return write;
}
export const reminderSchema = z.object({
  lessonMinutes: z.number().int().nonnegative().nullable(),
  examMinutes: z.number().int().nonnegative().nullable(),
  issue: z.string().nullable(),
});
export const getReminders = () => request("/api/reminders", reminderSchema);
export const getSettings = (signal?: AbortSignal) =>
  request("/api/settings", settingsSchema, { signal: signal ?? null });
export const getSyncRuns = () => request("/api/sync-runs", z.array(syncRunSchema));
export function getTimetable(term?:string) {
  const query=new URLSearchParams();if(term)query.set('term',term);
  return request(`/api/timetable?${query}`,timetableViewSchema);
}
export function getExams(term?: string) {
  return request(`/api/exams${term ? `?term=${encodeURIComponent(term)}` : ""}`, examViewSchema);
}

export const CHANGES_READY = "bjut:changes";
const syncProgress = z.object({
  id: z.string(), running: z.boolean(), current: z.string(), total: z.number(),
  completed: z.number(), failed: z.array(z.string()), attention: z.boolean(), finished: z.number(),
  updated: z.array(z.string()).optional(), rankingsDenied: z.boolean().optional(),
});
export type SyncProgress = z.infer<typeof syncProgress>;
let scheduled = false;
let checkingScheduler: Promise<SyncProgress> | undefined;
export function getSyncProgress(fresh = false) {
  if (checkingScheduler && !fresh) return checkingScheduler;
  const probe = request("/api/sync/status", syncProgress)
    .then((status) => {
      scheduled = true;
      return status;
    })
    .finally(() => {
      if (checkingScheduler === probe) checkingScheduler = undefined;
    });
  checkingScheduler = probe;
  return probe;
}
export async function syncEverything() {
  const report = await campusRequest("/api/sync/all", {}, syncProgress);
  window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: report }));
}
const pendingSchedules = new Map<string, Promise<void>>();
function syncSchedule(scope: "timetable" | "exams", term: string | undefined, automatic: boolean) {
  // A user-selected historical semester still needs a dedicated request.
  if (scheduled && automatic && !term) return Promise.resolve();
  const key = `${scope}:${term ?? "all"}`;
  const existing = pendingSchedules.get(key);
  if (existing) return existing;
  const run = async () => {
    // 切换学期或从课表进入时，先等正在进行的教务请求结束。
    if (automatic && (pendingSync || pendingSchedules.size || (!term && checkingScheduler))) {
      await Promise.allSettled([pendingSync, ...pendingSchedules.values(), !term && checkingScheduler]);
      if (!term && scheduled) return;
    }
    if (automatic && !beginAutomaticAcademicSync(key)) return;
    try {
      const query = term ? `?term=${encodeURIComponent(term)}` : "";
      await mutate(`/api/${scope}/sync${query}`, { method: "POST" });
      resumeAutomaticAcademicSync();
      if (scope === 'exams' && typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGES_READY));
    } catch (error) {
      // An inconclusive response must not suppress the next visit to this semester.
      if (scope === "timetable" && error instanceof ApiError && error.code === "TIMETABLE_NOT_OPEN") {
        forgetAutomaticAttempt(key);
      }
      pauseAutomaticAcademicSync(error);
      throw error;
    } finally {
      if (automatic) finishAutomaticAcademicSync();
    }
  };
  const operation = run().finally(() => pendingSchedules.delete(key));
  pendingSchedules.set(key, operation);
  return operation;
}
export function syncTimetable(term?: string, options: { automatic?: boolean } = {}) {
  return syncSchedule("timetable", term, options.automatic ?? false);
}
export function syncExams(term?: string, options: { automatic?: boolean } = {}) {
  return syncSchedule("exams", term, options.automatic ?? false);
}
export function parseNetworkStatus(payload: unknown): NetworkStatus {
  return networkStatusSchema.parse(payload);
}

let pendingNetworkStatus: Promise<NetworkStatus> | null = null;
export function getNetworkStatus(force = false): Promise<NetworkStatus> {
  if (pendingNetworkStatus === null) {
    const pending = request(force ? "/api/network?refresh=1" : "/api/network", networkStatusSchema);
    pendingNetworkStatus = pending.then(
      (status) => {
        pendingNetworkStatus = null;
        return status;
      },
      (error: unknown) => {
        pendingNetworkStatus = null;
        throw error;
      },
    );
  }
  return pendingNetworkStatus;
}

export async function setCourseInclusion(id: string, inclusionStatus: InclusionStatus): Promise<void> {
  await mutate(`/api/courses/${encodeURIComponent(id)}/inclusion`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ inclusionStatus }),
  });
}

export async function saveCredentials(username: string, password: string, initial = false): Promise<void> {
  await mutate(initial ? "/api/setup" : "/api/settings/credentials", {
    method: initial ? "POST" : "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (initial || snapshots.settings.read()?.username !== username) clearPageCache("academic");
  resetAutomaticAcademicSync();
  if (typeof window !== "undefined") window.dispatchEvent(new Event("bjut:account-changed"));
}

export async function changeCampusLogin(
  service: CampusService,
  data: { username: string; password: string } | { copyAcademic: string } | { remove: string },
) {
  await mutate("/api/settings/credentials/" + service, {
    method: "remove" in data ? "DELETE" : "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify("remove" in data ? { username: data.remove } : data),
  });
  clearPageCache(service);
  snapshots.settings.remove();
  window.dispatchEvent(new CustomEvent("bjut:service-changed", { detail: service }));
}

export async function saveSyncSettings(syncTime: string, baseUrl: string): Promise<void> {
  await mutate("/api/settings/sync", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ syncTime, baseUrl }),
  });
}

export async function saveWeightedOnly(weightedOnly: boolean): Promise<void> {
  await mutate("/api/settings/weighted-only", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ weightedOnly }),
  });
}

export async function saveLocalDomain(localDomain: string): Promise<void> {
  await mutate("/api/settings/local-domain", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ localDomain }),
  });
}

export async function restartService(): Promise<z.infer<typeof restartResultSchema>> {
  const response = await mutationResponse("/api/settings/restart", { method: "POST" });
  const payload = await responsePayload(response);
  const parsed = restartResultSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", parsed.error.message, { cause: parsed.error });
  return parsed.data;
}

let pendingSync: Promise<z.infer<typeof syncRunSchema>> | null = null;
export function startSync(): Promise<z.infer<typeof syncRunSchema>> {
  if (pendingSync) return pendingSync;
  pendingSync = performSync().then(
    result => {
      resumeAutomaticAcademicSync();
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGES_READY));
      return result;
    },
    error => { pauseAutomaticAcademicSync(error); throw error; },
  ).finally(() => { pendingSync = null; });
  return pendingSync;
}

async function performSync(): Promise<z.infer<typeof syncRunSchema>> {
  const response = await mutationResponse("/api/sync", { method: "POST" });
  const payload = await responsePayload(response);
  const parsed = syncRunSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", parsed.error.message, { cause: parsed.error });
  return parsed.data;
}

export async function loginNetwork(): Promise<z.infer<typeof networkLoginSchema>> {
  const response = await mutationResponse("/api/network/login", { method: "POST" });
  const payload = await responsePayload(response);
  const parsed = networkLoginSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", parsed.error.message, { cause: parsed.error });
  return parsed.data;
}


export async function requestWifiNameAccess(): Promise<void> {
  const response = await mutationResponse("/api/network/wifi-authorization", { method: "POST" });
  const result = z.object({opened:z.literal(true)}).safeParse(await responsePayload(response));
  if (!result.success) throw new ApiError("INVALID_RESPONSE", "无法打开 Wi-Fi 名称授权窗口");
}

export async function getEnrollment() {
  const { enrollmentSchema } = await import("../domain/enrollment");
  return request("/api/enrollment", enrollmentSchema);
}
export async function queryEnrollment(command: EnrollmentAction) {
  const { enrollmentSchema } = await import("../domain/enrollment");
  switch (command.action) {
    case "search": return campusRequest("/api/enrollment/search", command.filter, enrollmentSchema);
    case "more": return campusRequest("/api/enrollment/more", { revision: command.revision }, enrollmentSchema);
    case "timetable": return campusRequest("/api/enrollment/timetable", {}, enrollmentSchema);
  }
}

export const getMailOverview = (refresh = false) => campusRequest("/api/mail", { refresh }, mailOverviewSchema);
export const setMailContactName = (mailbox: string, scope: string, contact: string, name: string) =>
  campusRequest("/api/mail/contact-name", { mailbox, scope, contact, name }, z.object({ name: z.string() }));
export async function getMailAttachment(data: {
  mailboxId: string; messageId: string; attachmentId: string; scope: string; folder?: "sent"; start?: number;
}, signal: AbortSignal) {
  const response = await mutationResponse("/api/mail/attachment", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data), signal, redirect: "error",
  });
  if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== "application/octet-stream") {
    throw new ApiError("INVALID_RESPONSE", "附件暂时无法下载");
  }
  return response.blob();
}
export const getMailMessage = (mailboxId: string, messageId: string, folder?: "sent", start?: number) =>
  campusRequest("/api/mail/message", { mailboxId, messageId, folder, start }, mailMessageSchema);
export const getMailHistory = (mailboxId: string, folder: "inbox" | "sent", start: number) =>
  campusRequest("/api/mail/history", { mailboxId, folder, start }, inboxSchema);
export const getSentMail = (mailboxId: string) => campusRequest("/api/mail/sent", { mailboxId }, inboxSchema);
export const sendMail = (mail: OutgoingMail) => campusRequest("/api/mail/send", mail,
  z.object({ sent: z.literal(true), sentId: z.string().optional() }));
export const getNetworkBilling = (refresh = false) => campusRequest("/api/network/billing", { refresh }, networkBillingSchema);

export async function openMailbox(id: string) {
  const result = await campusRequest("/api/mail/open", { id }, z.object({
    path: z.string().regex(/^\/api\/mail\/launch\/[a-zA-Z0-9_-]{32}$/),
  }));
  return result.path;
}
const updateStatus = z.object({
  autoInstall: z.boolean().optional(), current: z.string(), latest: z.string().nullable(), ready: z.string().nullable(),
  summary: z.string().nullish(), rollbackReady: z.string().nullish(), rollbackTarget: z.string().nullish(),
  rollbackSize: z.number().nonnegative().optional(),
  size: z.number().nonnegative(), received: z.number().nonnegative(),
  checkedAt: z.string().nullable(), error: z.string().nullable(),
  phase: z.enum(["idle", "checking", "downloading", "installing"]),
});
export type SoftwareStatus = z.infer<typeof updateStatus>;
export type UpdateAction = "check" | "download" | "install" | "rollback/download" | "rollback/install";
export const updateCache = pageCache("software", updateStatus);
export const setAutoInstall = (enabled: boolean) => campusRequest("/api/updates/automatic", { enabled }, updateStatus);
export const getUpdateStatus = () => request("/api/updates", updateStatus);
export function softwareUpdate(action: UpdateAction, version: string | null) {
  return mutate("/api/updates/" + action, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action === "rollback/install" ? { version, confirm: true }
      : action === "install" || action === "rollback/download" ? { version } : {}),
  });
}

export const githubStatus = z.object({
  login: z.string().nullable(), starred: z.boolean(), cli: z.boolean(), latest: z.number().int().positive().nullable(),
  pending: z.array(z.object({ id: z.string(), title: z.string(), body: z.string(), retryAt: z.number(), draft: z.number() })),
});
export type GithubStatus = z.infer<typeof githubStatus>;
export const getGithubStatus = () => request("/api/github", githubStatus);
export const githubAction = (action: "link" | "unlink" | "wish" | "star" | "retry" | "discard", data: object) =>
  campusRequest("/api/github/" + action, { ...data, confirm: true }, githubStatus);
