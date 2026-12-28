import { z } from "zod";
import { localFetch } from "./runtime";
import { pageCache } from "./page-cache";

export const learningProfile = z.object({
  phone: z.string().default(""),
  root: z.string().default(""),
  saved: z.boolean().default(false),
});
// The local service fills the phone field in memory. Only the folder and
// configuration flag need to survive a browser restart.
export const learningSettings = pageCache("settings", learningProfile.omit({ phone: true }), "learning");
export async function learningCall(path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    const response = await localFetch("/api/session");
    if (!response.ok) throw new Error("无法获取本地会话");
    const session = await response.json();
    headers["x-csrf-token"] = session.csrfToken;
    headers["content-type"] = "application/json";
  }
  const response = await localFetch(
    `/api/learning${path}`,
    body === undefined ? {} : { method: "POST", headers, body: JSON.stringify(body) },
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "请求失败");
  return data;
}
