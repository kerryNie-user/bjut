import { z } from "zod";
import { campusRequest, request } from "./local-api";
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
  const url = "/api/learning" + path;
  return body === undefined
    ? request(url, z.any())
    : campusRequest(url, body, z.any());
}
