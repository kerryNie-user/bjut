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
