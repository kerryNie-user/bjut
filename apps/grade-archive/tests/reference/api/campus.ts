import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RequestRejectedError } from "../../../src/domain/errors.js";
import type { CampusService } from "../campus/service.js";

const query = z.object({ refresh: z.boolean().default(false) }).strict();
const open = z.object({ id: z.string().min(1).max(128) }).strict();
const message = z.object({
  mailboxId: z.string().min(1).max(128),
  messageId: z.string().min(1).max(256),
}).strict();

function validate<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new RequestRejectedError("INVALID_REQUEST", "校园服务请求参数无效");
  return result.data;
}

export function registerCampusRoutes(app: FastifyInstance, campus: CampusService) {
  app.post("/api/mail", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return campus.mail(validate(query, request.body ?? {}).refresh);
  });
  app.post("/api/mail/message", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { mailboxId, messageId } = validate(message, request.body);
    return campus.message(mailboxId, messageId);
  });
  app.post("/api/network/billing", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return campus.network(validate(query, request.body ?? {}).refresh);
  });
  app.post("/api/mail/open", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { id } = validate(open, request.body);
    return { path: await campus.prepareMailbox(id) };
  });

  // Only the new tab receives the official redirect. Keep both the one-use path and SID out of logs.
  app.get<{ Params: { key: string } }>("/api/mail/launch/:key", { logLevel: "silent" }, async (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const link = campus.consumeMailbox(request.params.key);
    if (!link) return reply.status(410).type("text/plain; charset=utf-8").send("入口已过期，请回到 MY 邮箱重新打开。");
    return reply.redirect(link);
  });
  app.addHook("onClose", async () => campus.clear());
}
