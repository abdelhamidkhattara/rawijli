import { translateText } from "@/i18n/core";

const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "/api").replace(/\/+$/, "");

export class ApiError extends Error {
  status: number;
  errors: Record<string, string[]>;
  constructor(message: string, status: number, errors: Record<string, string[]> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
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

export async function apiRaw<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  headers.set("Accept", "application/json");

  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }

  if (!response.ok) {
    const errors = (body as { errors?: Record<string, string[]> } | null)?.errors ?? {};
    throw new ApiError(translateText(messageFrom(body, `Request failed (${response.status})`)), response.status, errors);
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
