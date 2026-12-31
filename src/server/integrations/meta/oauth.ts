import "server-only";

import { getMetaConfig, type MetaConfig } from "../config";
import { IntegrationError } from "../errors";
import { asRecord, assertGraphSuccess, requestJson } from "../http";
import type {
  ConnectionEntity,
  ConnectionKind,
  DiscoveredMetaAccount,
  MetaPermissions,
  MetaTokenBundle,
  PublishPayload,
  PublishResult,
} from "../types";

/**
 * Meta Graph API OAuth & endpoint client.
 * Endpoints and parameters verified against official Meta docs (developers.facebook.com, Dec 2026):
 * - Dialog: GET https://www.facebook.com/{graph-api-version}/dialog/oauth (client_id, redirect_uri, state,
 *   response_type=code, scope CSV, optional auth_type=rerequest for declined permissions).
 * - Short-lived exchange: GET {graph}/{version}/oauth/access_token (client_id, client_secret, redirect_uri, code).
 * - Long-lived exchange: GET {graph}/{version}/oauth/access_token (grant_type=fb_exchange_token, client_id, client_secret, fb_exchange_token).
 * - Permission check: GET {graph}/{version}/me/permissions -> { data: [{ permission, status: granted|declined|expired }] }.
 * - Discovery: GET /me/adaccounts (fields=id,name,account_status,currency&limit=100), GET /me/accounts
 *   (fields=id,name,access_token,tasks&limit=100 or instagram_business_account{id,username}).
 * - Token refresh: GET /oauth/access_token?grant_type=fb_exchange_token&...
 * - Revoke app permissions: DELETE /{user-id}/permissions (with user token; returns true / { success: true }).
 */

type JsonRecord = Record<string, unknown>;

export function metaAuthorizationUrl(
  state: string,
  options?: { rerequest?: boolean; scopes?: string[]; config?: MetaConfig },
): string {
  const cfg = options?.config ?? getMetaConfig();
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: cfg.redirectUri,
    state,
    response_type: "code",
    scope: (options?.scopes ?? cfg.scopes).join(","),
  });
  if (options?.rerequest) params.set("auth_type", "rerequest");
  return `https://www.facebook.com/${cfg.graphVersion}/dialog/oauth?${params.toString()}`;
}

async function metaTokenEndpoint(
  params: Record<string, string>,
  label: string,
  cfg: MetaConfig,
): Promise<JsonRecord> {
  const res = await requestJson({
    method: "GET",
    url: `${cfg.graphBase}/oauth/access_token`,
    query: params,
    timeoutMs: cfg.timeoutMs,
    label,
  });
  try {
    return assertGraphSuccess(res, label);
  } catch (err) {
    // Short/long token exchange errors are OAuth failures; never leak client_secret from error strings.
    if (err instanceof IntegrationError) {
      throw new IntegrationError({
        kind: "oauth",
        message: err.message,
        httpStatus: err.httpStatus,
        providerCode: err.providerCode,
        needsReauth: false,
      });
    }
    throw err;
  }
}

export async function exchangeMetaCode(code: string, config?: MetaConfig): Promise<MetaTokenBundle> {
  const cfg = config ?? getMetaConfig();
  const shortBody = await metaTokenEndpoint(
    {
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      redirect_uri: cfg.redirectUri,
      code,
    },
    "Meta code exchange",
    cfg,
  );
  const shortToken = typeof shortBody.access_token === "string" ? shortBody.access_token : "";
  if (!shortToken) {
    throw new IntegrationError({ kind: "invalid_response", message: "Meta did not return an access token." });
  }
  const shortExpires =
    shortBody.expires_in !== undefined && Number.isFinite(Number(shortBody.expires_in))
      ? Number(shortBody.expires_in)
      : null;

  // Legacy behavior: exchange short-lived token for long-lived token, falling back to short token on failure.
  try {
    const longBody = await metaTokenEndpoint(
      {
        grant_type: "fb_exchange_token",
        client_id: cfg.appId,
        client_secret: cfg.appSecret,
        fb_exchange_token: shortToken,
      },
      "Meta long-lived token exchange",
      cfg,
    );
    const longToken = typeof longBody.access_token === "string" ? longBody.access_token : "";
    if (!longToken) throw new Error("empty long token");
    const longExpires =
      longBody.expires_in !== undefined && Number.isFinite(Number(longBody.expires_in)) && Number(longBody.expires_in) > 0
        ? Number(longBody.expires_in)
        : null;
    return { accessToken: longToken, expiresInSeconds: longExpires ?? 50 * 24 * 60 * 60, longLived: true };
  } catch {
    return { accessToken: shortToken, expiresInSeconds: shortExpires, longLived: false };
  }
}

export async function fetchMetaPermissions(accessToken: string, config?: MetaConfig): Promise<MetaPermissions> {
  const cfg = config ?? getMetaConfig();
  const res = await requestJson({
    method: "GET",
    url: `${cfg.graphBase}/me/permissions`,
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "Meta permission check",
  });
  const root = assertGraphSuccess(res, "Meta permission check", [accessToken]);
  if (!Array.isArray(root.data)) {
    throw new IntegrationError({
      kind: "invalid_response",
      message: "Meta permission check did not return a permissions list.",
      needsReauth: false,
    });
  }
  const permissions: Record<string, string> = {};
  for (const raw of root.data) {
    if (asRecord(raw) && typeof asRecord(raw).permission === "string") {
      const row = asRecord(raw);
      permissions[String(row.permission)] = typeof row.status === "string" ? row.status : "";
    }
  }
  const granted = Object.entries(permissions)
    .filter(([, status]) => status === "granted")
    .map(([permission]) => permission);
  const declined = Object.entries(permissions)
    .filter(([, status]) => status !== "granted")
    .map(([permission]) => permission);
  return { permissions, granted, declined };
}

export async function fetchMetaUserId(accessToken: string, config?: MetaConfig): Promise<string | null> {
  const cfg = config ?? getMetaConfig();
  try {
    const res = await requestJson({
      method: "GET",
      url: `${cfg.graphBase}/me`,
      query: { fields: "id" },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Meta user lookup",
    });
    const root = assertGraphSuccess(res, "Meta user lookup", [accessToken]);
    return typeof root.id === "string" && root.id ? root.id : null;
  } catch {
    return null;
  }
}

/**
 * Permission requirements by connection kind — a successful OAuth login is NOT enough.
 * - ad_account: ads_read OR ads_management (official Marketing API authorization).
 * - page: pages_show_list (publishing additionally requires pages_manage_posts).
 * - profile: pages_show_list AND instagram_basic (publishing additionally requires instagram_content_publish).
 */
export function metaMissingRequiredPermissions(
  kind: ConnectionKind,
  granted: string[],
): string[] {
  const set = new Set(granted);
  if (kind === "ad_account") {
    return set.has("ads_read") || set.has("ads_management") ? [] : ["ads_read (or ads_management)"];
  }
  if (kind === "page") {
    return set.has("pages_show_list") ? [] : ["pages_show_list"];
  }
  if (kind === "profile") {
    const missing: string[] = [];
    if (!set.has("pages_show_list")) missing.push("pages_show_list");
    if (!set.has("instagram_basic")) missing.push("instagram_basic");
    return missing;
  }
  return [];
}

function hasPageContentTask(tasks: unknown): boolean {
  if (!Array.isArray(tasks)) return true;
  if (tasks.length === 0) return false;
  return tasks.includes("CREATE_CONTENT") || tasks.includes("MANAGE");
}

function computeCapabilities(
  kind: ConnectionKind,
  grantedSet: Set<string>,
  tasks: unknown,
): Record<string, boolean> {
  if (kind === "ad_account") {
    return {
      read: true,
      adsRead: grantedSet.has("ads_read") || grantedSet.has("ads_management"),
      adsManage: grantedSet.has("ads_management"),
      businessManage: grantedSet.has("business_management"),
      publish: false,
    };
  }
  if (kind === "page") {
    return {
      read: true,
      publish: grantedSet.has("pages_manage_posts") && hasPageContentTask(tasks),
      readEngagement: grantedSet.has("pages_read_engagement"),
      adsManage: grantedSet.has("ads_management"),
    };
  }
  if (kind === "profile") {
    return {
      read: true,
      publish: grantedSet.has("instagram_content_publish") && hasPageContentTask(tasks),
      readEngagement: grantedSet.has("pages_read_engagement"),
      instagramBasic: grantedSet.has("instagram_basic"),
    };
  }
  return { read: false, publish: false };
}

export async function discoverMetaAccounts(
  kind: ConnectionKind,
  accessToken: string,
  granted: string[],
  config?: MetaConfig,
): Promise<DiscoveredMetaAccount[]> {
  const cfg = config ?? getMetaConfig();
  const grantedSet = new Set(granted);

  if (kind === "ad_account") {
    const res = await requestJson({
      method: "GET",
      url: `${cfg.graphBase}/me/adaccounts`,
      query: { fields: "id,name,account_status,currency", limit: 100 },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Meta ad account discovery",
    });
    const root = assertGraphSuccess(res, "Meta ad account discovery", [accessToken]);
    const list = Array.isArray(root.data) ? root.data : [];
    return list
      .map(asRecord)
      .filter((row) => row.id !== undefined && row.id !== null && String(row.id).length > 0)
      .map((row) => ({
        externalId: String(row.id),
        name: String(row.name ?? row.id),
        accessToken,
        usesPageToken: false,
        metadata: {
          account_status: row.account_status ?? null,
          currency: row.currency ?? null,
        },
        capabilities: computeCapabilities("ad_account", grantedSet, undefined),
      }));
  }

  if (kind === "page") {
    const res = await requestJson({
      method: "GET",
      url: `${cfg.graphBase}/me/accounts`,
      query: { fields: "id,name,access_token,tasks", limit: 100 },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Meta page discovery",
    });
    const root = assertGraphSuccess(res, "Meta page discovery", [accessToken]);
    const list = Array.isArray(root.data) ? root.data : [];
    return list
      .map(asRecord)
      .filter((row) => row.id !== undefined && row.id !== null && String(row.id).length > 0)
      .map((row) => {
        const hasPageToken = typeof row.access_token === "string" && row.access_token.length > 0;
        return {
          externalId: String(row.id),
          name: String(row.name ?? row.id),
          accessToken: hasPageToken ? String(row.access_token) : accessToken,
          usesPageToken: hasPageToken,
          metadata: {
            page_id: String(row.id),
            page_name: row.name ?? null,
            tasks: Array.isArray(row.tasks) ? row.tasks : [],
          },
          capabilities: computeCapabilities("page", grantedSet, row.tasks),
        };
      });
  }

  // kind === 'profile' -> Instagram professional accounts linked to Pages
  const res = await requestJson({
    method: "GET",
    url: `${cfg.graphBase}/me/accounts`,
    query: { fields: "id,name,access_token,instagram_business_account{id,username}", limit: 100 },
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "Meta Instagram profile discovery",
  });
  const root = assertGraphSuccess(res, "Meta Instagram profile discovery", [accessToken]);
  const list = Array.isArray(root.data) ? root.data : [];
  const out: DiscoveredMetaAccount[] = [];
  for (const raw of list) {
    const row = asRecord(raw);
    const ig = asRecord(row.instagram_business_account);
    if (!ig.id || String(ig.id).length === 0) continue;
    const hasPageToken = typeof row.access_token === "string" && row.access_token.length > 0;
    out.push({
      externalId: String(ig.id),
      name: String(ig.username ?? row.name ?? "Instagram profile"),
      accessToken: hasPageToken ? String(row.access_token) : accessToken,
      usesPageToken: hasPageToken,
      metadata: {
        page_id: row.id !== undefined ? String(row.id) : null,
        page_name: row.name ?? null,
        username: ig.username ?? null,
      },
      capabilities: computeCapabilities("profile", grantedSet, row.tasks),
    });
  }
  return out;
}

export async function fetchMetaSyncData(
  connection: ConnectionEntity,
  accessToken: string,
  config?: MetaConfig,
): Promise<{ spend30d?: number; metadataPatch: Record<string, unknown> }> {
  const cfg = config ?? getMetaConfig();
  if (connection.kind === "ad_account") {
    const res = await requestJson({
      method: "GET",
      url: `${cfg.graphBase}/${encodeURIComponent(connection.externalId)}/insights`,
      query: {
        date_preset: "last_30d",
        fields: "spend,impressions,clicks,actions,account_currency",
      },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Meta ad account insights sync",
    });
    const root = assertGraphSuccess(res, "Meta ad account insights sync", [accessToken]);
    const list = Array.isArray(root.data) ? root.data : [];
    const row = list.length > 0 ? asRecord(list[0]) : {};
    const parsedSpend = Number(row.spend ?? 0);
    const spend = Number.isFinite(parsedSpend) ? parsedSpend : 0;
    return {
      spend30d: spend,
      metadataPatch: {
        insights: row,
        currency: row.account_currency ?? connection.metadata.currency ?? null,
      },
    };
  }

  const fields =
    connection.kind === "profile"
      ? "id,name,username,followers_count,media_count"
      : "id,name,fan_count,followers_count";
  const res = await requestJson({
    method: "GET",
    url: `${cfg.graphBase}/${encodeURIComponent(connection.externalId)}`,
    query: { fields },
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "Meta account sync",
  });
  const root = assertGraphSuccess(res, "Meta account sync", [accessToken]);
  return { metadataPatch: { account: root } };
}

export async function refreshMetaToken(
  currentAccessToken: string,
  config?: MetaConfig,
): Promise<{ accessToken: string; expiresInSeconds: number | null }> {
  const cfg = config ?? getMetaConfig();
  const res = await requestJson({
    method: "GET",
    url: `${cfg.graphBase}/oauth/access_token`,
    query: {
      grant_type: "fb_exchange_token",
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      fb_exchange_token: currentAccessToken,
    },
    timeoutMs: cfg.timeoutMs,
    label: "Meta token refresh",
  });
  const root = assertGraphSuccess(res, "Meta token refresh", [currentAccessToken, cfg.appSecret]);
  const token = typeof root.access_token === "string" ? root.access_token : "";
  if (!token) {
    throw new IntegrationError({ kind: "invalid_response", message: "Meta refresh did not return an access token." });
  }
  const expiresIn =
    root.expires_in !== undefined && Number.isFinite(Number(root.expires_in)) && Number(root.expires_in) > 0
      ? Number(root.expires_in)
      : null;
  return { accessToken: token, expiresInSeconds: expiresIn };
}

/**
 * Revokes app permissions for the Meta user via official DELETE /{user-id}/permissions.
 * Caller ensures this user token is not shared by other active workspace connections.
 */
export async function revokeMetaPermissionsRequest(
  accessToken: string,
  metaUserId?: string | null,
  config?: MetaConfig,
): Promise<void> {
  const cfg = config ?? getMetaConfig();
  const target = metaUserId && metaUserId.trim() ? encodeURIComponent(metaUserId.trim()) : "me";
  const res = await requestJson({
    method: "DELETE",
    url: `${cfg.graphBase}/${target}/permissions`,
    bearerToken: accessToken,
    timeoutMs: cfg.timeoutMs,
    label: "Meta permission revocation",
  });
  const body = res.json;
  if (!res.ok || graphHasError(body)) {
    const env = graphErrorEnvelopeMessage(body);
    throw new IntegrationError({
      kind: "http",
      httpStatus: res.status,
      message: `Meta permission revocation failed${env ? `: ${env}` : ` (HTTP ${res.status})`}.`,
    });
  }
  // Official responses: boolean true, { success: true }, or empty body on 2xx.
  if (body === true) return;
  if (asRecord(body).success === true) return;
  if (body !== null && typeof body !== "object") {
    if (String(body) === "true") return;
  }
  // Empty object / null body on 2xx without error envelope is accepted by Graph as success.
  if (res.text.trim() === "" || res.text.trim() === "{}" || body === null) return;
  if (asRecord(body).success === false) {
    throw new IntegrationError({ kind: "http", message: "Meta reported permission revocation unsuccessful." });
  }
}

function graphHasError(body: unknown): boolean {
  return Boolean(asRecord(body).error);
}

function graphErrorEnvelopeMessage(body: unknown): string | null {
  const err = asRecord(asRecord(body).error);
  return typeof err.message === "string" ? err.message.slice(0, 180) : null;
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

/** MetaConnector::publish port — strictly gated on granted permissions and official endpoints. */
export async function publishToMeta(
  connection: ConnectionEntity,
  accessToken: string,
  grantedScopes: string[],
  payload: PublishPayload,
  config?: MetaConfig,
): Promise<PublishResult> {
  const cfg = config ?? getMetaConfig();
  const granted = new Set(grantedScopes);
  const caption = String(payload.caption ?? payload.title ?? "");

  if (connection.kind === "page") {
    if (!granted.has("pages_manage_posts")) {
      throw new IntegrationError({
        kind: "permission",
        message: "Meta permission pages_manage_posts was not granted for this connection. Reconnect and approve Page publishing.",
      });
    }
    const res = await requestJson({
      method: "POST",
      url: `${cfg.graphBase}/${encodeURIComponent(connection.externalId)}/feed`,
      form: {
        message: caption,
        ...(payload.link ? { link: payload.link } : {}),
      },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Meta page feed publish",
    });
    const root = assertGraphSuccess(res, "Meta page feed publish", [accessToken]);
    if (!root.id || String(root.id).length === 0) {
      throw new IntegrationError({ kind: "invalid_response", message: "Meta did not return a post ID." });
    }
    return { reference: String(root.id), status: "published", driver: "meta" };
  }

  if (connection.kind === "profile") {
    if (!granted.has("instagram_content_publish") || !granted.has("instagram_basic")) {
      throw new IntegrationError({
        kind: "permission",
        message: "Meta permissions instagram_basic and instagram_content_publish are required to publish to Instagram.",
      });
    }
    const imageUrl = payload.image_url || absolutePublicUrl(payload.path);
    if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
      throw new IntegrationError({
        kind: "permission",
        message: "Instagram publishing needs a public image URL or an uploaded image creative.",
      });
    }
    const containerRes = await requestJson({
      method: "POST",
      url: `${cfg.graphBase}/${encodeURIComponent(connection.externalId)}/media`,
      form: { image_url: imageUrl, caption },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Instagram media container creation",
    });
    const container = assertGraphSuccess(containerRes, "Instagram media container creation", [accessToken]);
    if (!container.id) {
      throw new IntegrationError({ kind: "invalid_response", message: "Instagram did not return a media container ID." });
    }
    const publishRes = await requestJson({
      method: "POST",
      url: `${cfg.graphBase}/${encodeURIComponent(connection.externalId)}/media_publish`,
      form: { creation_id: String(container.id) },
      bearerToken: accessToken,
      timeoutMs: cfg.timeoutMs,
      label: "Instagram media publish",
    });
    const published = assertGraphSuccess(publishRes, "Instagram media publish", [accessToken]);
    if (!published.id) {
      throw new IntegrationError({ kind: "invalid_response", message: "Instagram did not return a published media ID." });
    }
    return { reference: String(published.id), status: "published", driver: "meta" };
  }

  throw new IntegrationError({
    kind: "permission",
    message: "Meta ad accounts cannot publish organic calendar posts.",
  });
}
