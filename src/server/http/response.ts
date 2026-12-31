import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { isAppError } from "./errors";
import { logger } from "@/server/logger";

export function ok<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ data }, init);
}

export function noContent() {
  return new NextResponse(null, { status: 204 });
}

export function fail(error: unknown) {
  if (error instanceof ZodError) {
    const errors: Record<string, string[]> = {};
    for (const issue of error.issues) {
      const key = issue.path.join(".") || "form";
      errors[key] = [...(errors[key] ?? []), issue.message];
    }
    return NextResponse.json(
      { message: "Validation failed", code: "VALIDATION_ERROR", errors },
      { status: 422 },
    );
  }

  if (isAppError(error)) {
    if (!error.expose) {
      logger.error("Unhandled application error", { message: error.message, code: error.code, status: error.status });
    }
    return NextResponse.json(
      {
        message: error.expose ? error.message : "Internal server error",
        code: error.code,
        ...(error.errors ? { errors: error.errors } : {}),
      },
      { status: error.status },
    );
  }

  logger.error("Unexpected error", {
    message: error instanceof Error ? error.message : "Unknown error",
  });
  return NextResponse.json(
    { message: "Internal server error", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}

export async function withErrorHandling<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (error) {
    return fail(error);
  }
}
