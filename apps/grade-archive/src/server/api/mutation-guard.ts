import type { FastifyRequest } from "fastify";

import { RequestRejectedError } from "../../domain/errors.js";

const allowedOrigins = new Set([
  "http://127.0.0.1:4318",
  "http://localhost:4318",
  "http://127.0.0.1:4319",
  "http://localhost:4319",
]);

export function assertLocalMutation(request: FastifyRequest, csrfToken: string): void {
  const origin = request.headers.origin;
  if (origin === undefined || (!allowedOrigins.has(origin) && !matchesRequestHost(origin, request.headers.host))) {
    throw new RequestRejectedError("FORBIDDEN_ORIGIN", `不允许的请求来源：${origin ?? "缺失"}`);
  }
  if (request.headers["x-csrf-token"] !== csrfToken) {
    throw new RequestRejectedError("INVALID_CSRF", "CSRF 令牌无效");
  }
}

function matchesRequestHost(origin: string, host: string | undefined): boolean {
  if (host === undefined) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
