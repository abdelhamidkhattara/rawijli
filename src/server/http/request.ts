import "server-only";

import { NextRequest } from "next/server";
import { AppError } from "./errors";
import { resolveClientIp } from "./ip";

export function getMaxJsonBodyBytes(): number {
  const raw = process.env.MAX_JSON_BODY_BYTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 1024) return Math.floor(n);
  }
  return 1_048_576; // 1 MiB default — far above all legitimate JSON payloads, blocks memory-exhaustion bodies
}

export async function readJson(request: NextRequest): Promise<unknown> {
  const maxBytes = getMaxJsonBodyBytes();
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError({ message: "Request body too large", status: 413, code: "VALIDATION_ERROR" });
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new AppError({ message: "Invalid JSON body", status: 400, code: "BAD_REQUEST" });
  }

  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new AppError({ message: "Request body too large", status: 413, code: "VALIDATION_ERROR" });
  }

  try {
    if (!text) return {};
    return JSON.parse(text);
  } catch {
    throw new AppError({ message: "Invalid JSON body", status: 400, code: "BAD_REQUEST" });
  }
}

export function clientIp(request: NextRequest) {
  return resolveClientIp({
    forwardedFor: request.headers.get("x-forwarded-for"),
    realIp: request.headers.get("x-real-ip"),
    trustedProxies: process.env.TRUSTED_PROXIES,
  });
}

export function isMultipart(request: NextRequest) {
  return (request.headers.get("content-type") ?? "").toLowerCase().includes("multipart/form-data");
}

export async function readFormData(request: NextRequest): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    throw new AppError({ message: "Invalid multipart form data", status: 422, code: "VALIDATION_ERROR" });
  }
}

export function appUrl() {
  return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}
