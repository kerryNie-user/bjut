import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { RequestRejectedError } from "../../../src/domain/errors.js";
import type { CredentialStore } from "../credentials/keychain.js";
import type { SettingsRepository } from "../db/settings-repository.js";
import { normalizeLocalDomain } from "../local-domain/domain.js";
import type { LocalDomainController } from "../local-domain/service.js";
import type { SyncService } from "../sync/sync-service.js";

interface SettingsRouteServices {
  readonly settings: SettingsRepository;
  readonly credentials: CredentialStore;
  readonly localDomainController: LocalDomainController;
  readonly syncService: SyncService;
  readonly onCredentialsSaved?: () => void | Promise<void>;
  readonly onCredentialsChanged?: () => void;
  readonly onSyncSettingsChanged?: () => void;
}

const credentialSchema = z.object({
  username: z.string().trim().min(1, "教务账号不能为空"),
  password: z.string().min(1, "教务密码不能为空"),
});

const syncSettingsSchema = z.object({
  syncTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "同步时间必须使用 HH:mm 格式"),
  baseUrl: z.url().refine((url) => url.startsWith("https://"), "教务地址必须使用 HTTPS"),
});

const settingsSchema = syncSettingsSchema.extend({
  weightedOnly: z.boolean(),
});

const weightedOnlySchema = z.object({
  weightedOnly: z.boolean(),
});

const localDomainSchema = z.object({
  localDomain: z.string(),
});

export function registerSettingsRoutes(app: FastifyInstance, services: SettingsRouteServices): void {
  app.get("/api/settings", async () => {
    const username = services.settings.get("username") ?? "";
    return {
      username,
      hasPassword: username.length > 0 ? await services.credentials.has(username) : false,
      syncTime: services.settings.get("sync_time") ?? "08:30",
      baseUrl: services.settings.get("base_url") ?? "https://jwglxt.bjut.edu.cn/",
      weightedOnly: services.settings.getBoolean("weighted_only", false),
      localDomain: services.settings.get("local_domain") ?? "bjut.com",
    };
  });

  app.post("/api/setup", async (request, reply) => {
    const parsed = credentialSchema.safeParse(request.body);
    if (!parsed.success) throw new RequestRejectedError("INVALID_REQUEST", "请输入教务账号和密码");
    await services.syncService.initialize(parsed.data.username, parsed.data.password);
    services.onCredentialsChanged?.();
    return reply.status(204).send();
  });

  app.put("/api/settings/credentials", async (request, reply) => {
    const parsed = credentialSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "凭据无效");
    }
    await services.credentials.save(parsed.data.username, parsed.data.password);
    services.settings.set("username", parsed.data.username);
    services.onCredentialsChanged?.();
    void services.onCredentialsSaved?.();
    return reply.status(204).send();
  });

  app.put("/api/settings", async (request, reply) => {
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "设置无效");
    }
    services.settings.set("sync_time", parsed.data.syncTime);
    services.settings.set("base_url", parsed.data.baseUrl);
    services.settings.setBoolean("weighted_only", parsed.data.weightedOnly);
    services.onSyncSettingsChanged?.();
    return reply.status(204).send();
  });

  app.patch("/api/settings/weighted-only", async (request, reply) => {
    const parsed = weightedOnlySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "显示设置无效");
    }
    services.settings.setBoolean("weighted_only", parsed.data.weightedOnly);
    return reply.status(204).send();
  });

  app.patch("/api/settings/sync", async (request, reply) => {
    const parsed = syncSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new RequestRejectedError("INVALID_REQUEST", parsed.error.issues[0]?.message ?? "同步设置无效");
    }
    services.settings.set("sync_time", parsed.data.syncTime);
    services.settings.set("base_url", parsed.data.baseUrl);
    services.onSyncSettingsChanged?.();
    return reply.status(204).send();
  });

  app.patch("/api/settings/local-domain", async (request, reply) => {
    const parsed = localDomainSchema.safeParse(request.body);
    if (!parsed.success) throw new RequestRejectedError("INVALID_REQUEST", "本地域名无效");
    let localDomain: string;
    try {
      localDomain = normalizeLocalDomain(parsed.data.localDomain);
    } catch {
      throw new RequestRejectedError("INVALID_REQUEST", "本地域名无效");
    }
    services.settings.set("local_domain", localDomain);
    return reply.status(204).send();
  });

  app.post("/api/settings/restart", async (request, reply) => {
    const localDomain = services.settings.get("local_domain") ?? "bjut.com";
    await services.localDomainController.applyAndRestart(localDomain);
    return reply.status(202).send({ localDomain, url: `http://${localDomain}` });
  });

  app.delete("/api/settings/credentials", async (request, reply) => {
    const username = services.settings.get("username");
    if (username !== null && username.length > 0) await services.credentials.delete(username);
    services.settings.set("username", "");
    services.onCredentialsChanged?.();
    return reply.status(204).send();
  });
}
