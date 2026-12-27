import type { FastifyRequest } from "fastify";

import { RequestRejectedError } from "../../../src/domain/errors.js";

const loopbackOrigins = new Set([
  "http://127.0.0.1:4318",
  "http://localhost:4318",
  "http://127.0.0.1:4319",
  "http://localhost:4319",
  "http://bjut.com",
  "http://www.bjut.com",
]);

export function assertAllowedHost(request: FastifyRequest, activeDomain: string): void {
  const host = request.headers.host?.toLowerCase();
  if (host === activeDomain || (host !== undefined && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host))) return;
  throw new RequestRejectedError("FORBIDDEN_HOST", `不允许的请求主机：${host ?? "缺失"}`);
}

export function assertLocalMutation(request: FastifyRequest, csrfToken: string, activeDomain: string): void {
  const origin = request.headers.origin;
  if (origin === undefined || (!loopbackOrigins.has(origin) && origin !== `http://${activeDomain}`)) {
    throw new RequestRejectedError("FORBIDDEN_ORIGIN", `不允许的请求来源：${origin ?? "缺失"}`);
  }
  if (request.headers["x-csrf-token"] !== csrfToken) {
    throw new RequestRejectedError("INVALID_CSRF", "CSRF 令牌无效");
  }
}
