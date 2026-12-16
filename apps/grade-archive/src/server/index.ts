import { registerLearningRoutes } from './learning/routes.js';
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import Fastify from "fastify";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";

import { registerErrorHandler } from "./api/error-handler.js";
import { registerCampusRoutes } from "./api/campus.js";
import { CampusService, type BillingClient } from "./campus/service.js";
import type { PortalLogin } from "./campus/portal.js";
import { JfselfClient } from "./jfself/client.js";
import { registerExamRoutes } from "./api/exams.js";
import { registerGradeRoutes } from "./api/grades.js";
import { registerImportRoute } from "./api/import.js";
import { registerNetworkRoutes } from "./api/network.js";
import { registerSettingsRoutes } from "./api/settings.js";
import { registerSyncRoutes } from "./api/sync.js";
import { assertAllowedHost, assertLocalMutation } from "./api/mutation-guard.js";
import type { CredentialStore } from "./credentials/keychain.js";
import { CourseRepository } from "./db/course-repository.js";
import { createDatabase } from "./db/database.js";
import { SettingsRepository } from "./db/settings-repository.js";
import { SyncRepository } from "./db/sync-repository.js";
import { ZhengfangExamClient, type ExamAdapter } from "./exams/client.js";
import { ExamRepository } from "./exams/repository.js";
import { ExamService } from "./exams/service.js";
import { ZhengfangClient } from "./jwgl/client.js";
import type { LocalDomainController } from "./local-domain/service.js";
import { readActiveLocalDomain } from "./local-domain/active-domain.js";
import type { NetworkService } from "./network/network-service.js";
import { configureNetworkProxy } from "./network-proxy.js";
import { createPlatformServices } from "./platform/services.js";
import type { GradeSyncAdapter } from "./sync/sync-service.js";
import { SyncService } from "./sync/sync-service.js";
import { DailySyncScheduler } from "./sync/scheduler.js";
import { registerTimetableRoutes } from './api/timetable.js';
import { TimetableRepository } from './timetable/repository.js';
import { TimetableService } from './timetable/service.js';
import { ZhengfangTimetableClient, type TimetableAdapter } from './timetable/client.js';

interface BuildServerOptions {
  readonly database?: DatabaseSync;
  readonly databasePath?: string;
  readonly logger?: boolean;
  readonly credentialStore?: CredentialStore;
  readonly gradeSyncAdapter?: GradeSyncAdapter;
  readonly networkService?: NetworkService;
  readonly serveStatic?: boolean;
  readonly enableScheduler?: boolean;
  readonly enableNetworkMonitor?: boolean;
  readonly localDomainController?: LocalDomainController;
  readonly activeLocalDomain?: string | (() => string);
  readonly platform?: NodeJS.Platform;
  readonly timetableAdapter?: TimetableAdapter;
  readonly examAdapter?: ExamAdapter;
  readonly portalLogin?: PortalLogin;
  readonly billingClient?: BillingClient;
}

export function buildServer(options: BuildServerOptions = {}) {
  const database = options.database ?? createDatabase(options.databasePath);
  const courses = new CourseRepository(database);
  const settings = new SettingsRepository(database);
  const syncRuns = new SyncRepository(database);
  const platformServices = createPlatformServices(options.platform, { getUsername: () => settings.get("username") ?? "" });
  const credentials = options.credentialStore ?? platformServices.credentials;
  const gradeSyncAdapter = options.gradeSyncAdapter ?? new ZhengfangClient();
  const networkService = options.networkService ?? platformServices.network;
  const localDomainController = options.localDomainController ?? platformServices.localDomain;
  const configuredDomain = options.activeLocalDomain;
  const activeLocalDomain: () => string = typeof configuredDomain === "function"
    ? configuredDomain
    : () => configuredDomain ?? readActiveLocalDomain();
  courses.normalizeInclusionRules();

  const app = Fastify({ logger: options.logger ?? true });
  void app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  if (options.serveStatic === true) {
    void app.register(fastifyStatic, { root: resolve("dist") });
  }
  registerErrorHandler(app);
  app.get("/api/health", async () => ({ status: "ok" as const }));
  const csrfToken = randomBytes(32).toString("hex");
  app.addHook("onRequest", async (request) => {
    const domain = activeLocalDomain();
    assertAllowedHost(request, domain);
    if (request.url.startsWith("/api/") && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      assertLocalMutation(request, csrfToken, domain);
    }
  });
  registerGradeRoutes(app, {
    courses,
    settings,
    csrfToken,
  });
  registerNetworkRoutes(app, { network: networkService });
  const campus = new CampusService(settings, credentials, options.billingClient ?? new JfselfClient(), options.portalLogin);
  registerCampusRoutes(app, campus);
  const timetable = new TimetableRepository(database);
  registerLearningRoutes(app,()=>({
    timetable:timetable.view().terms.flatMap(term=>(timetable.view(term.code).snapshot?.lessons??[]).map(lesson=>({name:lesson.name,termCode:term.code,termName:term.code}))),
    grades:courses.list().map(course=>({name:course.name,termCode:course.termCode,termName:course.termName})),
  }),database);
  registerTimetableRoutes(app,timetable,new TimetableService(timetable,settings,credentials,options.timetableAdapter??new ZhengfangTimetableClient()));
  registerExamRoutes(app, new ExamService(
    new ExamRepository(database), settings, credentials, options.examAdapter ?? new ZhengfangExamClient(),
  ));
  registerImportRoute(app, courses);
  const syncService = new SyncService(courses, syncRuns, settings, credentials, gradeSyncAdapter);
  registerSyncRoutes(
    app,
    syncRuns,
    syncService,
  );
  const scheduler = options.enableScheduler === true
    ? new DailySyncScheduler(settings, credentials, syncService, (error) => {
      app.log.error({ err: error }, "background sync failed");
    })
    : null;
  registerSettingsRoutes(app, {
    settings,
    credentials,
    localDomainController,
    onCredentialsChanged: () => {
      campus.clear();
      networkService.credentialsChanged?.();
    },
    ...(scheduler === null ? {} : {
      onCredentialsSaved: () => scheduler.syncNow(),
      onSyncSettingsChanged: () => scheduler.reschedule(),
    }),
  });
  if (options.enableNetworkMonitor === true) {
    app.addHook("onReady", async () => { networkService.startMonitoring?.(); });
    app.addHook("preClose", async () => { networkService.stopMonitoring?.(); });
  }
  if (scheduler !== null) app.addHook("onReady", () => scheduler.start());
  if (options.serveStatic === true) {
    app.setNotFoundHandler((request, reply) => {
      if (request.method === "GET" && !request.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.status(404).send({ code: "NOT_FOUND", message: `找不到 ${request.method} ${request.url}` });
    });
  }
  app.addHook("onClose", async () => database.close());
  app.addHook("onClose", async () => scheduler?.stop());
  return app;
}

export function parsePort(value: string | undefined): number {
  if (value === undefined) return 4319;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`无效端口：${value}`);
  return port;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href) {
  const databasePath = process.env.GRADE_ARCHIVE_DATABASE;
  configureNetworkProxy();
  const app = buildServer({
    ...(databasePath === undefined ? {} : { databasePath }),
    serveStatic: process.env.GRADE_ARCHIVE_SERVE_STATIC === "1",
    enableScheduler: true,
    enableNetworkMonitor: true,
  });
  await app.listen({ host: "127.0.0.1", port: parsePort(process.env.GRADE_ARCHIVE_PORT) });
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void app.close().catch(error => {
      app.log.error({ err: error }, "server shutdown failed");
      process.exitCode = 1;
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
