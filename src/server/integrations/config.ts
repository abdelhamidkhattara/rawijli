import "server-only";

/**
 * Configuration ports matching legacy config/services.php keys and .env(.prod).example variables.
 * Defaults follow official current docs (checked 2026-12-25):
 * - Graph API latest is v27.0; v21.0 expires 2027-01-21 and Marketing API only keeps ~90-day older versions
 *   (Marketing API v24.0 already expired 2026-10-06). Default META_GRAPH_VERSION is v25.0 (supported until 2028-07-29),
 *   overridable via META_GRAPH_VERSION.
 */

export const DEFAULT_META_SCOPES_CSV =
  "ads_read,ads_management,business_management,pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish";

export const DEFAULT_TIKTOK_SCOPES_CSV = "user.info.basic,video.publish";

export function parseCsvScopes(raw: string | null | undefined, fallbackCsv = ""): string[] {
  const source = raw !== undefined && raw !== null ? raw : fallbackCsv;
  return source
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function positiveIntEnv(name: string, fallback: number): number {
  const raw = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function appBaseUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

export function frontendBaseUrl(): string {
  const candidate = process.env.FRONTEND_URL?.trim() || appBaseUrl();
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return appBaseUrl();
    return candidate.replace(/\/+$/, "");
  } catch {
    return appBaseUrl();
  }
}

export interface MetaConfig {
  appId: string;
  appSecret: string;
  configured: boolean;
  redirectUri: string;
  graphUrl: string;
  graphVersion: string;
  graphBase: string;
  scopes: string[];
  timeoutMs: number;
}

export function getMetaConfig(): MetaConfig {
  const appId = process.env.META_APP_ID?.trim() || "";
  const appSecret = process.env.META_APP_SECRET?.trim() || "";
  const graphUrl = (process.env.META_GRAPH_URL?.trim() || "https://graph.facebook.com").replace(/\/+$/, "");
  const rawVersion = (process.env.META_GRAPH_VERSION?.trim() || "v25.0").replace(/^\/+|\/+$/g, "");
  const graphVersion = rawVersion.startsWith("v") ? rawVersion : `v${rawVersion}`;
  return {
    appId,
    appSecret,
    configured: Boolean(appId && appSecret),
    redirectUri:
      process.env.META_REDIRECT_URI?.trim() || `${appBaseUrl()}/api/connections/oauth/meta/callback`,
    graphUrl,
    graphVersion,
    graphBase: `${graphUrl}/${graphVersion}`,
    scopes: parseCsvScopes(process.env.META_SCOPES, DEFAULT_META_SCOPES_CSV),
    timeoutMs: positiveIntEnv("META_HTTP_TIMEOUT_MS", 30_000),
  };
}

export interface TikTokConfig {
  clientKey: string;
  clientSecret: string;
  configured: boolean;
  redirectUri: string;
  contentBase: string;
  marketingBase: string;
  scopes: string[];
  timeoutMs: number;
  userInfoTimeoutMs: number;
}

export function getTikTokConfig(): TikTokConfig {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim() || process.env.TIKTOK_APP_ID?.trim() || "";
  const clientSecret =
    process.env.TIKTOK_CLIENT_SECRET?.trim() || process.env.TIKTOK_APP_SECRET?.trim() || "";
  return {
    clientKey,
    clientSecret,
    configured: Boolean(clientKey && clientSecret),
    redirectUri:
      process.env.TIKTOK_REDIRECT_URI?.trim() ||
      `${appBaseUrl()}/api/connections/oauth/tiktok/callback`,
    contentBase: (process.env.TIKTOK_CONTENT_BASE?.trim() || "https://open.tiktokapis.com").replace(/\/+$/, ""),
    marketingBase: (process.env.TIKTOK_MARKETING_BASE?.trim() || "https://business-api.tiktok.com").replace(/\/+$/, ""),
    scopes: parseCsvScopes(process.env.TIKTOK_SCOPES, DEFAULT_TIKTOK_SCOPES_CSV),
    timeoutMs: positiveIntEnv("TIKTOK_HTTP_TIMEOUT_MS", 30_000),
    userInfoTimeoutMs: positiveIntEnv("TIKTOK_USER_INFO_TIMEOUT_MS", 20_000),
  };
}

/** Raw INTEGRATIONS_DRIVER value (legacy config('services.integrations.driver'), default 'auto'). */
export function getIntegrationsDriver(): string {
  return (process.env.INTEGRATIONS_DRIVER?.trim() || "auto") as string;
}

/** Exact port of AppServiceProvider::useLive('integrations', $configured). */
export function shouldUseLiveIntegrations(configured: boolean): boolean {
  const driver = getIntegrationsDriver();
  return driver === "live" || (driver === "auto" && configured);
}

export function isPlatformConfigured(platform: "meta" | "tiktok"): boolean {
  return platform === "meta" ? getMetaConfig().configured : getTikTokConfig().configured;
}
