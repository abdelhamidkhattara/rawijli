import "server-only";

import { getMetaConfig } from "../config";
import type { MetaConnector } from "../contracts";
import { errorToSafeMessage } from "../errors";
import type {
  ConnectionEntity,
  PublishPayload,
  PublishResult,
  RefreshOutcome,
  RevokeOutcome,
  SyncOutcome,
  TokenContext,
} from "../types";
import {
  fetchMetaSyncData,
  publishToMeta,
  refreshMetaToken,
  revokeMetaPermissionsRequest,
} from "./oauth";

/**
 * Port of App\Providers\Live\MetaConnector.
 * Live accounts are never guessed from a shared token — discovery happens only inside OAuth callback.
 * All DB writes & token encryption are performed by the connection service from returned outcomes.
 */
export class LiveMetaConnector implements MetaConnector {
  async accounts(_kind: string) {
    return [];
  }

  async sync(connection: ConnectionEntity, tokens: TokenContext): Promise<SyncOutcome> {
    const nowIso = new Date().toISOString();
    if (!tokens.accessToken) {
      const msg = "No Meta access token. Reconnect the account.";
      return {
        status: "needs_reauth",
        lastError: msg,
        historyEntry: { status: "needs_reauth", synced_at: nowIso, campaigns: 0, driver: "meta", error: msg },
      };
    }

    // Expired user token: try refreshing via fb_exchange_token once before calling Graph resources.
    let activeToken = tokens.accessToken;
    let refreshedDuringSync = false;
    let refreshedOutcome: RefreshOutcome | null = null;
    if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() <= Date.now()) {
      refreshedOutcome = await this.refresh(connection, tokens);
      if (!refreshedOutcome.ok || !refreshedOutcome.newAccessToken) {
        const msg = refreshedOutcome.lastError || "Access token expired — reconnect this account to resume syncing.";
        return {
          status: "needs_reauth",
          lastError: msg,
          historyEntry: { status: "needs_reauth", synced_at: nowIso, campaigns: 0, driver: "meta", error: msg },
        };
      }
      activeToken = refreshedOutcome.newAccessToken;
      refreshedDuringSync = true;
    }

    try {
      const data = await fetchMetaSyncData(connection, activeToken);
      return {
        status: "connected",
        lastError: null,
        spend30d: data.spend30d,
        metadataPatch: data.metadataPatch,
        lastSyncAt: new Date(),
        newAccessToken: refreshedDuringSync ? activeToken : undefined,
        newTokenExpiresAt: refreshedDuringSync && refreshedOutcome ? refreshedOutcome.newTokenExpiresAt ?? null : undefined,
        refreshedDuringSync,
        historyEntry: {
          status: "connected",
          synced_at: new Date().toISOString(),
          campaigns: 0,
          ...(data.spend30d !== undefined ? { spend_30d: data.spend30d } : {}),
          driver: "meta",
        },
      };
    } catch (err) {
      const safe = errorToSafeMessage(err, "Meta sync failed.");
      const needsReauth =
        (err as { needsReauth?: boolean })?.needsReauth === true ||
        (err as { httpStatus?: number })?.httpStatus === 401 ||
        (err as { httpStatus?: number })?.httpStatus === 403;
      return {
        status: needsReauth ? "needs_reauth" : "connected",
        lastError: safe,
        historyEntry: {
          status: needsReauth ? "needs_reauth" : "connected",
          synced_at: new Date().toISOString(),
          campaigns: 0,
          driver: "meta",
          error: safe,
        },
        nonFatalFailure: !needsReauth,
        failureMessage: safe,
      };
    }
  }

  async refresh(_connection: ConnectionEntity, tokens: TokenContext): Promise<RefreshOutcome> {
    const cfg = getMetaConfig();
    if (!tokens.accessToken) {
      return {
        ok: false,
        needsReauth: true,
        lastError: "No Meta access token. Reconnect the account.",
        reason: "no_token",
      };
    }
    if (!cfg.configured) {
      return {
        ok: false,
        needsReauth: true,
        lastError: "Meta OAuth is not configured on the server. Reconnect when credentials are configured.",
        reason: "not_configured",
      };
    }

    try {
      const refreshed = await refreshMetaToken(tokens.accessToken, cfg);
      const expiresMs = (refreshed.expiresInSeconds && refreshed.expiresInSeconds > 0 ? refreshed.expiresInSeconds : 50 * 86400) * 1000;
      return {
        ok: true,
        needsReauth: false,
        newAccessToken: refreshed.accessToken,
        newRefreshToken: null,
        newTokenExpiresAt: new Date(Date.now() + expiresMs),
        lastError: null,
      };
    } catch (err) {
      return {
        ok: false,
        needsReauth: true,
        lastError: errorToSafeMessage(err, "Meta token refresh failed."),
        reason: "refresh_failed",
      };
    }
  }

  async publish(
    connection: ConnectionEntity,
    tokens: TokenContext,
    payload: PublishPayload,
  ): Promise<PublishResult> {
    if (!tokens.accessToken) {
      throw new Error("Meta connection needs reconnection before publishing.");
    }
    // Check stored granted scopes too — never assume OAuth success granted publishing permissions.
    if (connection.scopes) {
      const required = connection.kind === "page" ? ["pages_manage_posts"] : connection.kind === "profile" ? ["instagram_content_publish"] : [];
      const missing = required.filter((s) => !connection.scopes!.includes(s));
      if (missing.length > 0) {
        throw new Error(`Missing Meta permissions for publishing: ${missing.join(", ")}.`);
      }
    }
    return publishToMeta(connection, tokens.accessToken, connection.scopes ?? [], payload);
  }

  async revoke(connection: ConnectionEntity, tokens: TokenContext): Promise<RevokeOutcome> {
    const cfg = getMetaConfig();
    if (!tokens.accessToken) return { attempted: false, revoked: false, skippedReason: "no_token" };
    if (!cfg.configured) return { attempted: false, revoked: false, skippedReason: "not_configured" };
    try {
      const metaUserId =
        typeof connection.metadata.meta_user_id === "string" ? connection.metadata.meta_user_id : null;
      await revokeMetaPermissionsRequest(tokens.accessToken, metaUserId, cfg);
      return { attempted: true, revoked: true };
    } catch (err) {
      return { attempted: true, revoked: false, error: errorToSafeMessage(err, "Meta token revocation failed.") };
    }
  }
}
