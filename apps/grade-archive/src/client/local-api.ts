import { z } from "zod";
import { localFetch } from "./runtime";

const sessionSchema = z.object({ csrfToken: z.string().min(32) });
const errorSchema = z.object({ code: z.string().optional(), message: z.string().min(1) });

export class ApiError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export async function responsePayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ApiError("INVALID_RESPONSE", "服务暂时不可用，请稍后再试", { cause: error });
  }
}

export async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await localFetch(path, init);
  const payload = await responsePayload(response);
  if (!response.ok) {
    const parsedError = errorSchema.safeParse(payload);
    if (parsedError.success) throw new ApiError(parsedError.data.code ?? `HTTP_${response.status}`, parsedError.data.message);
    throw new ApiError(`HTTP_${response.status}`, "服务暂时无法响应，请稍后重试");
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError("INVALID_RESPONSE", "暂时无法读取数据，请刷新重试", {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

let sessionPromise: Promise<z.infer<typeof sessionSchema>> | null = null;
function getSession() {
  sessionPromise ??= request("/api/session", sessionSchema).catch(error => {
    sessionPromise = null;
    throw error;
  });
  return sessionPromise;
}

export async function mutationResponse(path: string, init: RequestInit, retry = true): Promise<Response> {
  const session = getSession();
  const { csrfToken } = await session;
  const headers = new Headers(init.headers);
  headers.set("x-csrf-token", csrfToken);
  const response = await localFetch(path, { ...init, headers });
  if (response.ok) return response;
  const payload = await responsePayload(response);
  const parsed = errorSchema.safeParse(payload);
  // A server restart rotates this token. Retry only a request rejected before dispatch.
  if (retry && response.status === 403 && parsed.success && parsed.data.code === "INVALID_CSRF") {
    if (sessionPromise === session) sessionPromise = null;
    return mutationResponse(path, init, false);
  }
  if (parsed.success) throw new ApiError(parsed.data.code ?? `HTTP_${response.status}`, parsed.data.message);
  throw new ApiError(`HTTP_${response.status}`, "服务暂时无法响应，请稍后重试");
}

export async function mutate(path: string, init: RequestInit): Promise<void> {
  await mutationResponse(path, init);
}

export async function campusRequest<T>(path: string, body: unknown, schema: z.ZodType<T>, method = "POST"): Promise<T> {
  const response = await mutationResponse(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new ApiError("INVALID_RESPONSE", "校园服务返回了无法识别的数据，请稍后刷新");
  return parsed.data;
}
