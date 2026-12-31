import "server-only";

import { AppError } from "@/server/http/errors";

export type AiErrorReason = "timeout" | "http" | "network" | "invalid_json" | "misconfigured";

export class AiProviderError extends Error {
  readonly reason: AiErrorReason;
  readonly httpStatus?: number;
  readonly timeoutMs?: number;
  readonly detail?: string;

  constructor(input: { reason: AiErrorReason; message: string; httpStatus?: number; timeoutMs?: number; detail?: string }) {
    super(input.message);
    this.name = "AiProviderError";
    this.reason = input.reason;
    this.httpStatus = input.httpStatus;
    this.timeoutMs = input.timeoutMs;
    this.detail = input.detail;
  }
}

export function redactSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .slice(0, 240);
}

/** Converts provider errors into safe client-facing errors (no keys, prompts with secrets or stack traces). */
export function toAiAppError(error: unknown, timeoutSeconds: number): AppError {
  if (error instanceof AiProviderError) {
    if (error.reason === "timeout") {
      return new AppError({
        message: `AI provider timed out after ${timeoutSeconds}s. Please try again.`,
        status: 504,
        code: "AI_TIMEOUT",
        expose: true,
        cause: error,
      });
    }
    if (error.reason === "misconfigured") {
      return new AppError({
        message: "AI provider is not configured (missing DEEPSEEK_API_KEY).",
        status: 503,
        code: "AI_NOT_CONFIGURED",
        expose: true,
        cause: error,
      });
    }
    const suffix = error.httpStatus ? ` (HTTP ${error.httpStatus})` : "";
    return new AppError({
      message: `AI provider request failed${suffix}. Please try again shortly.`,
      status: 502,
      code: "AI_PROVIDER_ERROR",
      expose: true,
      cause: error,
    });
  }
  return new AppError({
    message: "AI provider request failed unexpectedly. Please try again.",
    status: 502,
    code: "AI_PROVIDER_ERROR",
    expose: true,
    cause: error,
  });
}
