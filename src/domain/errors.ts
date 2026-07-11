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
  constructor(code: "FORBIDDEN_ORIGIN" | "INVALID_CSRF" | "INVALID_REQUEST", message: string) {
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
