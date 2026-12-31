import "server-only";

import { getTikTokConfig, parseCsvScopes, type TikTokConfig } from "../config";
import { IntegrationError, sanitizeProviderText } from "../errors";
import { asRecord, requestJson, type HttpJsonResult } from "../http";
import type { ConnectionEntity, PublishPayload, PublishResult, TikTokTokenBundle, TikTokTokenResult } from "../types";

/**
 * TikTok Login Kit / OAuth v2 client — verified against official docs (developers.tiktok.com, Nov–Dec 2026):
 * - Authorize: https://www.tiktok.com/v2/auth/authorize/ (client_key, scope CSV, response_type=code, redirect_uri,
 *   state, optional disable_auto_auth=1). Redirect returns code, scopes (granted CSV), state or error/error_description.
 * - Token: POST {content_base}/v2/oauth/token/ (application/x-www-form-urlencoded)
 *   - authorization_code: client_key, client_secret, code, grant_type, redirect_uri
 *   - refresh_token: client_key, client_secret, grant_type=refresh_token, refresh_token (ROTATES refresh_token!)
 *   Success body: access_token, expires_in, refresh_token, refresh_expires_in, open_id, scope (authorized CSV), token_type.
 *   Error body: { error: string, error_description: string, log_id: string } (can appear without access_token).
 * - Revoke: POST {content_base}/v2/oauth/revoke/ (client_key, client_secret, token=<access_token>) -> {} on success.
 * - User info: GET {content_base}/v2/user/info/?fields=... Bearer token; body has data.user + error.code ("ok" on success).
 *   Fields by scope: user.info.basic -> open_id, union_id, avatar_url, avatar_url_100, avatar_large_url, display_name;
 *   user.info.profile -> bio_description/profile_deep_link/is_verified/username;
 *   user.info.stats -> follower_count/following_count/likes_count/video_count.
 */

type JsonRecord = Record<string, unknown>;

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function numOrNull(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Extracts OAuth error info from official { error: string, error_description } or v2 { error: { code, message } } shapes. */
function readOAuthOrApiError(body: unknown): { code: string | null; message: string | null; logId: string | null } {
  const root = asRecord(body);
  const e = root.error;
  if (typeof e === "string" && e && e !== "ok") {
    return {
      code: e,
      message: typeof root.error_description === "string" ? root.error_description : null,
      logId: typeof root.log_id === "string" ? root.log_id : null,
    };
  }
  if (e && typeof e === "object" && !Array.isArray(e)) {
    const eo = e as JsonRecord;
    const code = typeof eo.code === "string" ? eo.code : null;
    if (code && code !== "ok") {
      return {
        code,
        message: typeof eo.message === "string" ? eo.message : null,
        logId: typeof eo.log_id === "string" ? eo.log_id : typeof root.log_id === "string" ? root.log_id : null,
      };
    }
  }
  return { code: null, message: null, logId: typeof root.log_id === "string" ? root.log_id : null };
}

export function tiktokAuthorizationUrl(
  state: string,
  options?: { disableAutoAuth?: boolean; scopes?: string[]; config?: TikTokConfig },
): string {
  const cfg = options?.config ?? getTikTokConfig();
  const params = new URLSearchParams({
    client_key: cfg.clientKey,
    redirect_uri: cfg.redirectUri,
    state,
    response_type: "code",
    scope: (options?.scopes ?? cfg.scopes).join(","),
  });
  if (options?.disableAutoAuth) params.set("disable_auto_auth", "1");
  return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
}

async function postTokenForm(
  form: Record<string, string>,
  label: string,
  cfg: TikTokConfig,
): Promise<HttpJsonResult> {
  return requestJson({
    method: "POST",
    url: `${cfg.contentBase}/v2/oauth/token/`,
    form,
    timeoutMs: cfg.timeoutMs,
    label,
  });
}

export async function exchangeTikTokCode(code: string, config?: TikTokConfig): Promise<TikTokTokenBundle> {
  const cfg = config ?? getTikTokConfig();
  const res = await postTokenForm(
    {
      client_key: cfg.clientKey,
      client_secret: cfg.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: cfg.redirectUri,
    },
    "TikTok code exchange",
    cfg,
  );
  const root = asRecord(res.json);
  const data = asRecord(root.data);
  const err = readOAuthOrApiError(res.json);

  const accessToken = strOrNull(root.access_token) ?? strOrNull(data.access_token) ?? "";
  if (err.code || !res.ok || !accessToken) {
    const detail = err.message ? sanitizeProviderText(err.message, [cfg.clientSecret]) : null;
    const message = detail
      ? detail
      : err.code
        ? `TikTok OAuth error: ${err.code}`
        : accessToken
          ? `TikTok token request failed (HTTP ${res.status}).`
          : "TikTok did not return an access token.";
    throw new IntegrationError({
      kind: "oauth",
      message: message.slice(0, 220),
      httpStatus: res.status,
      providerCode: err.code ?? undefined,
      logId: err.logId ?? undefined,
      needsReauth: false,
    });
  }

  const scopeRaw = typeof root.scope === "string" ? root.scope : typeof data.scope === "string" ? data.scope : null;
  const expiresIn = numOrNull(root.expires_in) ?? numOrNull(data.expires_in);
  const refreshExpiresIn = numOrNull(root.refresh_expires_in) ?? numOrNull(data.refresh_expires_in);

  return {
    accessToken,
    refreshToken: strOrNull(root.refresh_token) ?? strOrNull(data.refresh_token),
    expiresInSeconds: expiresIn && expiresIn > 0 ? expiresIn : null,
    refreshExpiresInSeconds: refreshExpiresIn && refreshExpiresIn > 0 ? refreshExpiresIn : null,
    openId: strOrNull(root.open_id) ?? strOrNull(data.open_id),
    grantedScopes: scopeRaw !== null ? parseCsvScopes(scopeRaw, "") : null,
  };
}

export async function refreshTikTokToken(refreshToken: string, config?: TikTokConfig): Promise<TikTokTokenResult> {
  const cfg = config ?? getTikTokConfig();
  let res: HttpJsonResult;
  try {
    res = await postTokenForm(
      {
        client_key: cfg.clientKey,
        client_secret: cfg.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      },
      "TikTok token refresh",
      cfg,
    );
  } catch (err) {
    // Timeout / network failure: transient — do NOT force needs_reauth for a transient blip.
    return {
      ok: false,
      needsReauth: false,
      transient: true,
      errorMessage: (err as Error)?.message || "TikTok token refresh network error.",
    };
  }

  const root = asRecord(res.json);
  const data = asRecord(root.data);
  const err = readOAuthOrApiError(res.json);
  const accessToken = strOrNull(root.access_token) ?? strOrNull(data.access_token);

  if (err.code || !res.ok || !accessToken) {
    const invalidGrantCodes = ["invalid_grant", "invalid_client", "unauthorized_client", "invalid_token"];
    const needsReauth =
      invalidGrantCodes.includes(err.code ?? "") ||
      (res.status >= 400 && res.status < 500 && res.status !== 429) ||
      // TikTok sometimes returns HTTP 200 with error body; non-transient OAuth grant errors imply reauth.
      (err.code !== null && !["server_error", "temporarily_unavailable", "rate_limit_exceeded"].includes(err.code));
    const detail = err.message ? sanitizeProviderText(err.message, [cfg.clientSecret, refreshToken]) : null;
    const message = detail
      ? detail
      : err.code
        ? `TikTok token refresh failed: ${err.code}`
        : `TikTok token refresh failed (HTTP ${res.status}).`;
    return {
      ok: false,
      needsReauth,
      transient: !needsReauth,
      errorMessage: message.slice(0, 220),
    };
  }

  const scopeRaw = typeof root.scope === "string" ? root.scope : typeof data.scope === "string" ? data.scope : null;
  const expiresIn = numOrNull(root.expires_in) ?? numOrNull(data.expires_in);
  const refreshExpiresIn = numOrNull(root.refresh_expires_in) ?? numOrNull(data.refresh_expires_in);

  return {
    ok: true,
    needsReauth: false,
    bundle: {
      accessToken,
      // Official docs: refresh tokens rotate on every refresh — always store the newly returned token.
      refreshToken: (strOrNull(root.refresh_token) ?? strOrNull(data.refresh_token)) || refreshToken,
      expiresInSeconds: expiresIn && expiresIn > 0 ? expiresIn : null,
      refreshExpiresInSeconds: refreshExpiresIn && refreshExpiresIn > 0 ? refreshExpiresIn : null,
      openId: strOrNull(root.open_id) ?? strOrNull(data.open_id),
      grantedScopes: scopeRaw !== null ? parseCsvScopes(scopeRaw, "") : null,
    },
  };
}

export async function revokeTikTokTokenRequest(accessToken: string, config?: TikTokConfig): Promise<void> {
  const cfg = config ?? getTikTokConfig();
  const res = await requestJson({
    method: "POST",
    url: `${cfg.contentBase}/v2/oauth/revoke/`,
    form: {
      client_key: cfg.clientKey,
      client_secret: cfg.clientSecret,
      token: accessToken,
    },
    timeoutMs: cfg.timeoutMs,
    label: "TikTok token revocation",
  });
  const err = readOAuthOrApiError(res.json);
  if (!res.ok || err.code) {
    throw new IntegrationError({
      kind: "http",
      httpStatus: res.status,
      message: err.message || `TikTok token revocation failed (HTTP ${res.status}).`,
    });
  }
  // Official success response is an empty object {} (or empty body) — both pass above.
}

/** Field lists strictly mapped to official scope requirements (user.info.basic / .profile / .stats). */
export const TIKTOK_BASIC_FIELDS = ["open_id", "display_name", "avatar_url", "union_id"];
export const TIKTOK_PROFILE_FIELDS = ["bio_description", "profile_deep_link", "is_verified", "username"];
export const TIKTOK_STATS_FIELDS = ["follower_count", "following_count", "likes_count", "video_count"];

export function fieldsForGrantedScopes(grantedScopes: string[]): string[] {
  const set = new Set(grantedScopes);
  const fields = set.has("user.info.basic") ? [...TIKTOK_BASIC_FIELDS] : ["open_id"];
  if (set.has("user.info.profile")) fields.push(...TIKTOK_PROFILE_FIELDS);
  if (set.has("user.info.stats")) fields.push(...TIKTOK_STATS_FIELDS);
  return fields;
}

function isScopeErrorCode(code: string | number | undefined): boolean {
  return code === "scope_permission_missed" || code === "scope_not_authorized";
}

async function fetchUserInfoFields(
  accessToken: string,
  fields: string[],
  cfg: TikTokConfig,
): Promise<{ user: JsonRecord | null }> {
  const res = await requestJson({
    method: "GET",
    url: `${cfg.contentBase}/v2/user/info/`,
    query: { fields: fields.join(",") },
    bearerToken: accessToken,
    timeoutMs: cfg.userInfoTimeoutMs,
    label: "TikTok user info",
  });
  const root = asRecord(res.json);
  const err = readOAuthOrApiError(res.json);
  // Official TikTok v2 envelope: error.code === 'ok' on success (even when HTTP 200).
  if (!res.ok || err.code !== null) {
    const code = err.code ?? undefined;
    const needsReauth =
      code === "access_token_invalid" ||
      (res.status === 401 && !isScopeErrorCode(code));
    throw new IntegrationError({
      kind: isScopeErrorCode(code) ? "permission" : needsReauth ? "oauth" : "http",
      message: `${err.message || "TikTok user info request failed"}${code ? ` (${code})` : ""}`.slice(0, 240),
      httpStatus: res.status,
      providerCode: code,
      needsReauth,
    });
  }
  const data = asRecord(root.data);
  const user = data.user !== undefined ? asRecord(data.user) : data;
  return { user: Object.keys(user).length > 0 || data.user !== undefined ? user : null };
}

/**
 * Fetches TikTok user info requesting ONLY fields allowed by granted scopes, with one basic-fields retry
 * if TikTok reports scope_permission_missed / scope_not_authorized.
 */
export async function fetchTikTokUserInfoScoped(
  accessToken: string,
  grantedScopes: string[],
  config?: TikTokConfig,
): Promise<{ user: JsonRecord | null; scopeLimited: boolean }> {
  const cfg = config ?? getTikTokConfig();
  const fields = fieldsForGrantedScopes(grantedScopes);
  try {
    const out = await fetchUserInfoFields(accessToken, fields, cfg);
    return { user: out.user, scopeLimited: false };
  } catch (err) {
    const code = err instanceof IntegrationError ? err.providerCode : undefined;
    if (isScopeErrorCode(code)) {
      // Never treat missing profile/stats scopes as an invalid token — retry with basic-only fields.
      const fallbackFields = grantedScopes.includes("user.info.basic")
        ? ["open_id", "display_name", "avatar_url"]
        : ["open_id"];
      try {
        const retry = await fetchUserInfoFields(accessToken, fallbackFields, cfg);
        return { user: retry.user, scopeLimited: true };
      } catch (retryErr) {
        if (retryErr instanceof IntegrationError && retryErr.needsReauth) throw retryErr;
        return { user: null, scopeLimited: true };
      }
    }
    throw err;
  }
}

function isLocalHostname(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1";
  } catch {
    return true;
  }
}

function absolutePublicUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  if (path.startsWith("/")) {
    const base = process.env.APP_URL?.trim() || "";
    if (base) return `${base.replace(/\/+$/, "")}${path}`;
  }
  return null;
}

function assertTikTokV2Success(res: HttpJsonResult, label: string): JsonRecord {
  const err = readOAuthOrApiError(res.json);
  if (!res.ok || err.code !== null) {
    const code = err.code ?? undefined;
    const needsReauth = code === "access_token_invalid" || (res.status === 401 && !isScopeErrorCode(code));
    throw new IntegrationError({
      kind: isScopeErrorCode(code) ? "permission" : needsReauth ? "oauth" : "http",
      message: `${label}: ${err.message || "request failed"}${code ? ` (${code})` : ""}`.slice(0, 240),
      httpStatus: res.status,
      providerCode: code,
      needsReauth,
    });
  }
  return asRecord(res.json);
}

/**
 * TikTokConnector::publish port — official Content Posting API Direct Post flow:
 * 1. Requires granted `video.publish` scope (checked before any HTTP call).
 * 2. Queries POST /v2/post/publish/creator_info/query/ for creator's allowed privacy_level_options and settings.
 * 3. Validates privacy_level against privacy_level_options (defaults to PUBLIC_TO_EVERYONE only if allowed, else SELF_ONLY / first option).
 * 4. Initializes direct post via POST /v2/post/publish/video/init/ with PULL_FROM_URL and required brand toggles.
 * 5. Checks error.code === 'ok' and real publish_id — never fabricates a reference ID.
 */
export async function publishToTikTok(
  connection: ConnectionEntity,
  accessToken: string,
  grantedScopes: string[],
  payload: PublishPayload,
  config?: TikTokConfig,
): Promise<PublishResult> {
  const cfg = config ?? getTikTokConfig();
  if (!grantedScopes.includes("video.publish")) {
    throw new IntegrationError({
      kind: "permission",
      message: "TikTok scope video.publish was not granted for this connection. Reconnect and approve video publishing.",
    });
  }

  const videoUrl = payload.video_url || absolutePublicUrl(payload.path);
  if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) {
    throw new IntegrationError({
      kind: "permission",
      message: "TikTok publishing needs a public video URL. Upload a video creative first.",
    });
  }
  if (isLocalHostname(videoUrl)) {
    throw new IntegrationError({
      kind: "permission",
      message: "TikTok PULL_FROM_URL requires a publicly reachable verified video URL (localhost URLs cannot be pulled by TikTok).",
    });
  }

  // Step 1 — Query Creator Info (official endpoint, POST, no body, application/json; charset=UTF-8).
  const creatorRes = await requestJson({
    method: "POST",
    url: `${cfg.contentBase}/v2/post/publish/creator_info/query/`,
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "TikTok creator info query",
    contentTypeJsonCharset: true,
    omitBody: true,
  });
  const creatorBody = assertTikTokV2Success(creatorRes, "TikTok creator info query");
  const creator = asRecord(creatorBody.data);
  const options = Array.isArray(creator.privacy_level_options) ? creator.privacy_level_options.map(String) : [];
  if (options.length === 0) {
    throw new IntegrationError({ kind: "invalid_response", message: "TikTok creator info returned no privacy level options." });
  }

  let privacyLevel: string;
  if (payload.privacy_level) {
    if (!options.includes(payload.privacy_level)) {
      throw new IntegrationError({
        kind: "permission",
        message: `Privacy level ${payload.privacy_level} is not available for this TikTok creator. Allowed: ${options.join(", ")}.`,
      });
    }
    privacyLevel = payload.privacy_level;
  } else if (options.includes("PUBLIC_TO_EVERYONE")) {
    privacyLevel = "PUBLIC_TO_EVERYONE";
  } else if (options.includes("SELF_ONLY")) {
    privacyLevel = "SELF_ONLY";
  } else {
    privacyLevel = options[0];
  }

  // Step 2 — Initialize direct post.
  const postInfo: JsonRecord = {
    title: String(payload.caption ?? payload.title ?? "").slice(0, 2200),
    privacy_level: privacyLevel,
    disable_comment: false,
    disable_duet: false,
    disable_stitch: false,
    brand_content_toggle: Boolean(payload.brand_content_toggle ?? false),
    brand_organic_toggle: Boolean(payload.brand_organic_toggle ?? false),
  };
  const initRes = await requestJson({
    method: "POST",
    url: `${cfg.contentBase}/v2/post/publish/video/init/`,
    json: {
      post_info: postInfo,
      source_info: {
        source: "PULL_FROM_URL",
        video_url: videoUrl,
      },
    },
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "TikTok video publish init",
    contentTypeJsonCharset: true,
  });
  const initBody = assertTikTokV2Success(initRes, "TikTok video publish init");
  const publishId = asRecord(initBody.data).publish_id;
  if (!publishId || String(publishId).length === 0) {
    throw new IntegrationError({
      kind: "invalid_response",
      message: "TikTok publish init did not return a publish_id.",
    });
  }

  void connection;
  return { reference: String(publishId), status: "published", driver: "tiktok" };
}
