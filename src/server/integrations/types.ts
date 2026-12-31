export type IntegrationPlatform = "meta" | "tiktok";
export type ConnectionKind = "page" | "profile" | "ad_account" | "tiktok_account";
export type ConnectionStatusValue = "connected" | "needs_reauth" | "disconnected";

/** DB-independent connection snapshot passed to connectors (never contains plaintext tokens). */
export interface ConnectionEntity {
  id: string;
  workspaceId: string;
  platform: IntegrationPlatform;
  kind: ConnectionKind;
  name: string;
  externalId: string;
  status: ConnectionStatusValue;
  driver: "sandbox" | "live";
  tokenExpiresAt: Date | null;
  scopes: string[] | null;
  metadata: Record<string, unknown>;
}

/** Decrypted tokens supplied in-memory by the service layer; never serialized or logged. */
export interface TokenContext {
  accessToken: string | null;
  refreshToken: string | null;
}

export interface SyncOutcome {
  status: "connected" | "needs_reauth";
  lastError: string | null;
  spend30d?: number;
  metadataPatch?: Record<string, unknown>;
  /** Newly issued tokens from an automatic refresh during sync (plaintext in memory only — service encrypts). */
  newAccessToken?: string;
  newRefreshToken?: string | null;
  newTokenExpiresAt?: Date | null;
  newScopes?: string[];
  lastSyncAt?: Date | null;
  historyEntry: Record<string, unknown>;
  /** When true, status remains connected (non-auth provider error) and the action returns HTTP 422 like legacy. */
  nonFatalFailure?: boolean;
  failureMessage?: string;
  refreshedDuringSync?: boolean;
}

export interface RefreshOutcome {
  ok: boolean;
  needsReauth: boolean;
  transient?: boolean;
  newAccessToken?: string;
  newRefreshToken?: string | null;
  newTokenExpiresAt?: Date | null;
  newScopes?: string[] | null;
  lastError?: string | null;
  reason?: string;
}

export interface RevokeOutcome {
  attempted: boolean;
  revoked: boolean;
  skippedReason?: string;
  error?: string;
}

export interface PublishPayload {
  title?: string | null;
  caption?: string | null;
  link?: string | null;
  image_url?: string | null;
  video_url?: string | null;
  path?: string | null;
  privacy_level?: string;
  brand_content_toggle?: boolean;
  brand_organic_toggle?: boolean;
}

export interface PublishResult {
  reference: string;
  status: "published";
  driver: string;
  channel?: string;
}

export interface ConnectorAccount {
  externalId: string;
  name: string;
  scopes: string[];
}

export interface DiscoveredMetaAccount {
  externalId: string;
  name: string;
  accessToken: string;
  usesPageToken: boolean;
  metadata: Record<string, unknown>;
  capabilities: Record<string, boolean>;
}

export interface MetaTokenBundle {
  accessToken: string;
  expiresInSeconds: number | null;
  longLived: boolean;
}

export interface MetaPermissions {
  permissions: Record<string, string>;
  granted: string[];
  declined: string[];
}

export interface TikTokTokenBundle {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number | null;
  refreshExpiresInSeconds: number | null;
  openId: string | null;
  /** Actual scopes granted by user per token response `scope`; null only if provider omitted the field. */
  grantedScopes: string[] | null;
}

export interface TikTokTokenResult {
  ok: boolean;
  needsReauth: boolean;
  bundle?: TikTokTokenBundle;
  errorMessage?: string;
  transient?: boolean;
}
