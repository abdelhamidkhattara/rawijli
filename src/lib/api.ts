import { translateText } from "@/i18n/core";

const BASE = "/api";
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

let csrfToken: string | null = null;

/** Stores the per-session CSRF token returned by /auth/login, /auth/register and /auth/me. */
export function setCsrfToken(token: string | null | undefined) {
  csrfToken = typeof token === "string" && token.length > 0 ? token : null;
}

export function getCsrfToken() {
  return csrfToken;
}

export class ApiError extends Error {
  status: number;
  errors: Record<string, string[]>;
  code?: string;
  constructor(message: string, status: number, errors: Record<string, string[]> = {}, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
    this.code = code;
  }
}

function messageFrom(body: unknown, fallback: string) {
  if (!body || typeof body !== "object") return fallback;
  const record = body as Record<string, unknown>;
  if (typeof record.message === "string" && record.message) return record.message;
  if (record.errors && typeof record.errors === "object") {
    const first = Object.values(record.errors as Record<string, string[]>)[0];
    if (Array.isArray(first) && first[0]) return first[0];
  }
  return fallback;
}

async function parseBody(response: Response): Promise<{ text: string; body: unknown }> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { text, body };
}

/** Re-reads the CSRF token bound to the current session cookie (used after a CSRF mismatch). */
async function refreshCsrfToken(): Promise<boolean> {
  try {
    const response = await fetch(`${BASE}/auth/me`, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) return false;
    const { body } = await parseBody(response);
    const token = (body as { data?: { csrfToken?: string | null } } | null)?.data?.csrfToken;
    if (typeof token === "string" && token.length > 0) {
      csrfToken = token;
      return true;
    }
  } catch {
    /* ignore - the original error will surface */
  }
  return false;
}

function isFormData(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
}

export async function apiRaw<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const mutating = MUTATING.has(method);

  const send = () => {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && init.body !== null && !headers.has("Content-Type") && !isFormData(init.body)) {
      headers.set("Content-Type", "application/json");
    }
    headers.set("Accept", "application/json");
    if (mutating && csrfToken) headers.set("x-csrf-token", csrfToken);
    return fetch(`${BASE}${path}`, {
      cache: "no-store",
      ...init,
      headers,
      credentials: "include",
    });
  };

  let response = await send();
  let parsed = await parseBody(response);

  if (
    !response.ok &&
    response.status === 403 &&
    mutating &&
    (parsed.body as { message?: string } | null)?.message === "Invalid CSRF token"
  ) {
    if (await refreshCsrfToken()) {
      response = await send();
      parsed = await parseBody(response);
    }
  }

  const { body } = parsed;
  if (!response.ok) {
    const record = body as { message?: string; errors?: Record<string, string[]>; code?: string } | null;
    const errors = record?.errors ?? {};
    throw new ApiError(
      translateText(messageFrom(body, `Request failed (${response.status})`)),
      response.status,
      errors,
      record?.code,
    );
  }

  return body as T;
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const body = await apiRaw<Record<string, unknown> | T>(path, init);
  if (body && typeof body === "object" && "data" in (body as Record<string, unknown>)) {
    return (body as Record<string, unknown>).data as T;
  }
  return body as T;
}

export function post<T = unknown>(path: string, data?: unknown) {
  return api<T>(path, { method: "POST", body: data === undefined ? undefined : JSON.stringify(data) });
}

export function patch<T = unknown>(path: string, data?: unknown) {
  return api<T>(path, { method: "PATCH", body: data === undefined ? undefined : JSON.stringify(data) });
}

export function remove<T = unknown>(path: string) {
  return api<T>(path, { method: "DELETE" });
}

export function postForm<T = unknown>(path: string, data: FormData) {
  return api<T>(path, { method: "POST", body: data });
}

export function patchForm<T = unknown>(path: string, data: FormData) {
  return api<T>(path, { method: "PATCH", body: data });
}

export function apiUrl(path: string) {
  return `${BASE}${path}`;
}
