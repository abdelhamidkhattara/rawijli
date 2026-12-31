import "server-only";

export type IntegrationErrorKind =
  | "timeout"
  | "network"
  | "http"
  | "oauth"
  | "permission"
  | "invalid_response"
  | "config";

/** Error type for provider calls — carries only safe, token-free messages. */
export class IntegrationError extends Error {
  readonly kind: IntegrationErrorKind;
  readonly httpStatus?: number;
  readonly providerCode?: string | number;
  readonly logId?: string;
  readonly needsReauth: boolean;

  constructor(input: {
    kind: IntegrationErrorKind;
    message: string;
    httpStatus?: number;
    providerCode?: string | number;
    logId?: string;
    needsReauth?: boolean;
  }) {
    super(sanitizeProviderText(input.message));
    this.name = "IntegrationError";
    this.kind = input.kind;
    this.httpStatus = input.httpStatus;
    this.providerCode = input.providerCode;
    this.logId = input.logId;
    this.needsReauth = input.needsReauth ?? false;
  }
}

/** Redacts tokens, secrets and query-string credentials without truncating (safe for JSON serialization). */
export function redactSecretsInText(input: string, extraSecrets: Array<string | null | undefined> = []): string {
  let out = String(input ?? "");
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join("[redacted]");
    }
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(EAA[A-Za-z0-9_-]{10,}|act\.[A-Za-z0-9._-]+|rft\.[A-Za-z0-9._-]+)\b/g, "[redacted]")
    .replace(
      /(client_secret|access_token|refresh_token|fb_exchange_token|appsecret_proof)=([^&\s"]+)/gi,
      "$1=[redacted]",
    )
    .replace(/https?:\/\/[^\s?"]+\?[^\s"]+/g, (url) => url.split("?")[0]);
}

/** Redacts tokens, secrets and query-string credentials from arbitrary provider strings (bounded length). */
export function sanitizeProviderText(input: string, extraSecrets: Array<string | null | undefined> = []): string {
  return redactSecretsInText(input, extraSecrets).slice(0, 300);
}

export function limitText(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, Math.max(0, max - 3)).join("") + "...";
}

export function errorToSafeMessage(error: unknown, fallback = "Connection failed. Try again."): string {
  if (error instanceof IntegrationError) return limitText(sanitizeProviderText(error.message), 220);
  if (error instanceof Error && error.message) return limitText(sanitizeProviderText(error.message), 220);
  return fallback;
}
