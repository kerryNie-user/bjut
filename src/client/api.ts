import { z } from "zod";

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
  inclusionSource: z.enum(["numbers_import", "manual", "rule"]),
  source: z.enum(["numbers", "excel", "csv", "jwgl"]),
});
const rankSchema = z.object({
  termCode: z.string(), rank: z.number(), cohortSize: z.number(), recordedAt: z.string(), source: z.string(),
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
  weightedAverage: z.number().nullable(),
  includedCredits: z.number(),
  weightedPoints: z.number(),
  pendingCount: z.number(),
  completedCourseCount: z.number(),
  totalCourseCount: z.number(),
  latestRank: rankSchema.nullable(),
  semesters: z.array(semesterSchema),
  recentCourses: z.array(courseSchema),
});
const sessionSchema = z.object({ csrfToken: z.string().min(32) });
const errorSchema = z.object({ code: z.string(), message: z.string() });
const settingsSchema = z.object({
  username: z.string(),
  hasPassword: z.boolean(),
  syncTime: z.string(),
  baseUrl: z.string(),
});
const syncRunSchema = z.object({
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
const importResultSchema = z.object({ importedCount: z.number() });

export type CourseDto = z.infer<typeof courseSchema>;
export type DashboardDto = z.infer<typeof dashboardSchema>;
export type InclusionStatus = z.infer<typeof inclusionSchema>;
export type SettingsDto = z.infer<typeof settingsSchema>;
export type SyncRunDto = z.infer<typeof syncRunSchema>;

export class ApiError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

async function responsePayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ApiError("INVALID_RESPONSE", `服务返回了无效 JSON：${text.slice(0, 160)}`, { cause: error });
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const payload = await responsePayload(response);
  if (!response.ok) {
    const parsedError = errorSchema.safeParse(payload);
    if (parsedError.success) throw new ApiError(parsedError.data.code, parsedError.data.message);
    throw new ApiError(`HTTP_${response.status}`, `请求失败：HTTP ${response.status}`);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError("INVALID_RESPONSE", `服务响应结构不匹配：${parsed.error.message}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

let sessionPromise: Promise<z.infer<typeof sessionSchema>> | null = null;
function getSession() {
  sessionPromise ??= request("/api/session", sessionSchema);
  return sessionPromise;
}

async function mutationResponse(path: string, init: RequestInit): Promise<Response> {
  const { csrfToken } = await getSession();
  const headers = new Headers(init.headers);
  headers.set("x-csrf-token", csrfToken);
  const response = await fetch(path, { ...init, headers });
  if (response.ok) return response;
  const payload = await responsePayload(response);
  const parsed = errorSchema.safeParse(payload);
  if (parsed.success) throw new ApiError(parsed.data.code, parsed.data.message);
  throw new ApiError(`HTTP_${response.status}`, `请求失败：HTTP ${response.status}`);
}

async function mutate(path: string, init: RequestInit): Promise<void> {
  await mutationResponse(path, init);
}

export const getDashboard = () => request("/api/dashboard", dashboardSchema);
export const getCourses = () => request("/api/courses", z.array(courseSchema));
export const getSettings = () => request("/api/settings", settingsSchema);
export const getSyncRuns = () => request("/api/sync-runs", z.array(syncRunSchema));

export async function setCourseInclusion(id: string, inclusionStatus: InclusionStatus): Promise<void> {
  await mutate(`/api/courses/${encodeURIComponent(id)}/inclusion`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ inclusionStatus }),
  });
}

export async function saveCredentials(username: string, password: string): Promise<void> {
  await mutate("/api/settings/credentials", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

export async function saveSettings(syncTime: string, baseUrl: string): Promise<void> {
  await mutate("/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ syncTime, baseUrl }),
  });
}

export async function clearCredentials(): Promise<void> {
  await mutate("/api/settings/credentials", { method: "DELETE" });
}

export async function uploadGrades(file: File): Promise<number> {
  const form = new FormData();
  form.set("file", file);
  const response = await mutationResponse("/api/import", { method: "POST", body: form });
  const payload = await responsePayload(response);
  const parsed = importResultSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", parsed.error.message, { cause: parsed.error });
  return parsed.data.importedCount;
}

export async function startSync(): Promise<SyncRunDto> {
  const response = await mutationResponse("/api/sync", { method: "POST" });
  const payload = await responsePayload(response);
  const parsed = syncRunSchema.safeParse(payload);
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", parsed.error.message, { cause: parsed.error });
  return parsed.data;
}
