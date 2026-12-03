export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class InvalidCourseError extends AppError {
  constructor(readonly courseId: string, reason: string) {
    super("INVALID_COURSE", `课程 ${courseId} 无效：${reason}`);
  }
}

export class DataIntegrityError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("DATA_INTEGRITY", message, options);
  }
}

export class RequestRejectedError extends AppError {
  constructor(code: "FORBIDDEN_HOST" | "FORBIDDEN_ORIGIN" | "INVALID_CSRF" | "INVALID_REQUEST", message: string) {
    super(code, message);
  }
}

export class CredentialStoreError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("CREDENTIAL_STORE_ERROR", message, options);
  }
}

export class ImportRowError extends AppError {
  constructor(
    readonly rowNumber: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super("IMPORT_ROW_ERROR", `第 ${rowNumber} 行：${message}`, options);
  }
}

export class ImportFileError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("IMPORT_FILE_ERROR", message, options);
  }
}

export class ParserChangedError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("PARSER_CHANGED", message, options);
  }
}

export class TimetableNotOpenError extends AppError {
  constructor(message = "该学期课表尚未开放查询，请稍后再试。") {
    super("TIMETABLE_NOT_OPEN", message);
  }
}

export class AuthenticationError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("AUTHENTICATION_FAILED", message, options);
  }
}

export class MissingCredentialsError extends AppError {
  constructor() {
    super("MISSING_CREDENTIALS", "尚未配置教务系统账号密码");
  }
}

export class RemoteRequestError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("REMOTE_REQUEST_FAILED", message, options);
  }
}

export class SettingsError extends AppError {
  constructor(message: string) {
    super("INVALID_SETTINGS", message);
  }
}

export class NetworkServiceError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super("NETWORK_SERVICE_ERROR", message, options);
  }
}

export class PlatformUnsupportedError extends AppError {
  constructor(message: string) {
    super("PLATFORM_UNSUPPORTED", message);
  }
}

export class LocalDomainServiceError extends AppError {
  constructor(code: "SERVICE_RESTART_UNAVAILABLE" | "PRIVILEGE_HELPER_UNAVAILABLE" | "SERVICE_RESTART_PENDING", message: string, options?: ErrorOptions) {
    super(code, message, options);
  }
}
