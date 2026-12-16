import type { FastifyInstance } from "fastify";

import { AppError } from "../../domain/errors.js";

const statusByCode: Readonly<Record<string, number>> = {
  FORBIDDEN_HOST: 403,
  FORBIDDEN_ORIGIN: 403,
  INVALID_CSRF: 403,
  INVALID_REQUEST: 400,
  INVALID_COURSE: 400,
  IMPORT_FILE_ERROR: 400,
  IMPORT_ROW_ERROR: 400,
  MISSING_CREDENTIALS: 400,
  AUTHENTICATION_FAILED: 401,
  PARSER_CHANGED: 502,
  REMOTE_REQUEST_FAILED: 502,
  NETWORK_SERVICE_ERROR: 502,
  CAMPUS_UNAVAILABLE: 502,
  PLATFORM_UNSUPPORTED: 501,
  INVALID_SETTINGS: 400,
  DATA_INTEGRITY: 409,
  TIMETABLE_NOT_OPEN: 409,
  SERVICE_RESTART_UNAVAILABLE: 503,
  PRIVILEGE_HELPER_UNAVAILABLE: 503,
  SERVICE_RESTART_PENDING: 409,
};

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "request failed");
    if (error instanceof AppError) {
      void reply.status(statusByCode[error.code] ?? 500).send({
        code: error.code,
        message: ({REMOTE_REQUEST_FAILED:"教务暂时无法连接",NETWORK_SERVICE_ERROR:"网络暂时不可用",PARSER_CHANGED:"教务数据暂时无法读取",INTERNAL_ERROR:"操作暂时无法完成"} as Record<string,string>)[error.code] ?? error.message,
      });
      return;
    }

    void reply.status(500).send({
      code: "INTERNAL_ERROR",
      message: "操作暂时无法完成，请稍后重试",
    });
  });
}
