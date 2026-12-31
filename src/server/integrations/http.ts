import "server-only";

import { IntegrationError } from "./errors";

type JsonRecord = Record<string, unknown>;

export interface HttpJsonOptions {
  method: "GET" | "POST" | "DELETE";
  /** Base URL without sensitive query parameters (path only is included in any error labels). */
  url: string;
  /** Non-secret query parameters (tokens should be passed via bearerToken, not query, where supported). */
  query?: Record<string, string | number | boolean | null | undefined>;
  form?: Record<string, string | null | undefined>;
  json?: JsonRecord;
  bearerToken?: string | null;
  timeoutMs: number;
  label: string;
  contentTypeJsonCharset?: boolean;
  omitBody?: boolean;
}

export interface HttpJsonResult {
  ok: boolean;
  status: number;
  json: unknown;
  text: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Executes an outbound provider HTTP request with a hard per-request timeout.
 * Never includes query strings, request bodies, or response tokens in thrown error messages.
 */
export async function requestJson(options: HttpJsonOptions): Promise<HttpJsonResult> {
  const u = new URL(options.url);
  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined && value !== null) u.searchParams.set(key, String(value));
    }
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.bearerToken) headers.Authorization = `Bearer ${options.bearerToken}`;

  let body: string | undefined;
  if (options.form && !options.omitBody) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers["Cache-Control"] = "no-cache";
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options.form)) {
      if (value !== undefined && value !== null) params.set(key, value);
    }
    body = params.toString();
  } else if (options.json && !options.omitBody) {
    headers["Content-Type"] = options.contentTypeJsonCharset ? "application/json; charset=UTF-8" : "application/json";
    body = JSON.stringify(options.json);
  } else if (options.omitBody && options.contentTypeJsonCharset) {
    headers["Content-Type"] = "application/json; charset=UTF-8";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, options.timeoutMs));
  let response: Response;
  try {
    response = await fetch(u.toString(), {
      method: options.method,
      headers,
      body,
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    const msg = (err as Error)?.message || "";
    if (name === "AbortError" || name === "TimeoutError" || /aborted|timed?\s*out/i.test(msg)) {
      throw new IntegrationError({
        kind: "timeout",
        message: `${options.label} timed out after ${Math.round(options.timeoutMs / 1000)}s.`,
      });
    }
    throw new IntegrationError({
      kind: "network",
      message: `${options.label} network error. Please try again.`,
    });
  } finally {
    clearTimeout(timer);
  }

  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }

  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  return { ok: response.ok, status: response.status, json, text };
}

export function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

/** Extracts Meta Graph error envelope `{ error: { message, code, error_subcode, type, fbtrace_id } }`. */
export function graphErrorEnvelope(json: unknown): { code?: number; subcode?: number; message?: string; type?: string } | null {
  const root = asRecord(json);
  const err = root.error;
  if (!isRecord(err)) return null;
  return {
    code: typeof err.code === "number" ? err.code : err.code !== undefined ? Number(err.code) : undefined,
    subcode: typeof err.error_subcode === "number" ? err.error_subcode : undefined,
    message: typeof err.message === "string" ? err.message : undefined,
    type: typeof err.type === "string" ? err.type : undefined,
  };
}

/** Throws IntegrationError when a Graph API response is an error envelope or non-2xx. */
export function assertGraphSuccess(
  res: HttpJsonResult,
  label: string,
  extraSecrets: Array<string | null | undefined> = [],
): JsonRecord {
  const env = graphErrorEnvelope(res.json);
  const root = asRecord(res.json);
  if (env || !res.ok) {
    const code = env?.code;
    const status = res.status;
    const needsReauth =
      status === 401 ||
      status === 403 ||
      code === 190 ||
      code === 102 ||
      env?.subcode === 463 ||
      env?.subcode === 467;
    const reason = env?.message || `${label} failed (HTTP ${status}).`;
    throw new IntegrationError({
      kind: needsReauth ? "oauth" : code === 200 || status === 403 ? "permission" : "http",
      message: `${label}: ${sanitizeForLabel(reason, extraSecrets)}${code !== undefined ? ` (code ${code})` : ""}`.slice(0, 260),
      httpStatus: status,
      providerCode: code,
      needsReauth,
    });
  }
  return root;
}

function sanitizeForLabel(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  return out.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 180);
}
