import "server-only";

import { z } from "zod";
import { AppError } from "./errors";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const uuidSchema = z.string().regex(UUID_RE, "Invalid identifier");

/** Validates a route param that must be a UUID; malformed ids behave like missing rows. */
export function uuidParam(value: string, label = "Resource") {
  if (!UUID_RE.test(value)) {
    throw new AppError({ message: `${label} not found`, status: 404, code: "NOT_FOUND" });
  }
  return value;
}

/** YYYY-MM-DD with real calendar validation. */
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Invalid date");

export const timeOnlySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");

export function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function todayIso() {
  return isoDate(new Date());
}

export function addDaysIso(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

export function daysBetween(from: string, to: string) {
  const start = new Date(`${from}T00:00:00.000Z`).getTime();
  const end = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.round((end - start) / 86_400_000);
}

/** Collects `{ path: string; message: string }` issues into the AppError errors map shape. */
export function fieldError(field: string, message: string) {
  return new AppError({
    message: "Validation failed",
    status: 422,
    code: "VALIDATION_ERROR",
    errors: { [field]: [message] },
  });
}
