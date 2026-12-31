import "server-only";

export type ApiErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"
  | "AI_PROVIDER_ERROR"
  | "AI_TIMEOUT"
  | "AI_NOT_CONFIGURED"
  | "PAYMENT_PROVIDER_UNAVAILABLE"
  | "REDIS_UNAVAILABLE"
  | "STORAGE_UNAVAILABLE";

export class AppError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly errors?: Record<string, string[]>;
  readonly expose: boolean;

  constructor(input: {
    message: string;
    status: number;
    code: ApiErrorCode;
    errors?: Record<string, string[]>;
    expose?: boolean;
    cause?: unknown;
  }) {
    super(input.message, input.cause ? { cause: input.cause } : undefined);
    this.name = "AppError";
    this.status = input.status;
    this.code = input.code;
    this.errors = input.errors;
    this.expose = input.expose ?? input.status < 500;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

