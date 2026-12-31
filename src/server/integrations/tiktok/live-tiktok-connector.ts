import "server-only";

import { getTikTokConfig } from "../config";
import type { TikTokConnector } from "../contracts";
import { errorToSafeMessage, IntegrationError } from "../errors";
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
  fetchTikTokUserInfoScoped,
  publishToTikTok,
  refreshTikTokToken,
  revokeTikTokTokenRequest,
} from "./oauth";

/** Port of App\Providers\Live\TikTokConnector with rotation-safe refresh, scope-aware sync and official revoke. */
export class LiveTikTokConnector implements TikTokConnector {
  async accounts() {
    // Live accounts are discovered during OAuth, never guessed from a shared token.
    return [];
  }

  async sync(connection: ConnectionEntity, tokens: TokenContext): Promise<SyncOutcome> {
    let activeAccess = tokens.accessToken;
    let activeRefresh = tokens.refreshToken;
    let effectiveScopes = connection.scopes && connection.scopes.length > 0 ? connection.scopes : ["user.info.basic"];
    let refreshedOutcome: RefreshOutcome | null = null;

    const reauthOutcome = (msg: string): SyncOutcome => ({
      status: "needs_reauth",
      lastError: msg,
      historyEntry: { status: "needs_reauth", synced_at: new Date().toISOString(), campaigns: 0, driver: "tiktok", error: msg },
    });

    // Token already expired locally — refresh first when we have a refresh token.
    const locallyExpired =
      connection.tokenExpiresAt !== null &&
      connection.tokenExpiresAt !== undefined &&
      connection.tokenExpiresAt.getTime() <= Date.now();

    if (!activeAccess || locallyExpired) {
      if (activeRefresh) {
        const refreshed = await this.refresh(connection, { accessToken: activeAccess, refreshToken: activeRefresh });
        if (refreshed.ok && refreshed.newAccessToken) {
          activeAccess = refreshed.newAccessToken;
          if (refreshed.newRefreshToken) activeRefresh = refreshed.newRefreshToken;
          if (refreshed.newScopes) effectiveScopes = refreshed.newScopes;
          refreshedOutcome = refreshed;
        }
        if (!refreshed.ok && refreshed.needsReauth) {
          return reauthOutcome(refreshed.lastError || "TikTok access token expired and refresh failed. Reconnect the account.");
        }
      }
      if (!activeAccess) {
        const msg = "No TikTok access token. Reconnect the account.";
        return reauthOutcome(msg);
      }
    }

    try {
      let info: Awaited<ReturnType<typeof fetchTikTokUserInfoScoped>>;
      try {
        info = await fetchTikTokUserInfoScoped(activeAccess, effectiveScopes);
      } catch (err) {
        // Official docs: on access_token_invalid, refresh token and retry once.
        if (err instanceof IntegrationError && err.needsReauth && activeRefresh && !refreshedOutcome) {
          const refreshed = await this.refresh(connection, { accessToken: activeAccess, refreshToken: activeRefresh });
          if (!refreshed.ok || !refreshed.newAccessToken) {
            return reauthOutcome(refreshed.lastError || "TikTok access token invalid. Reconnect the account.");
          }
          activeAccess = refreshed.newAccessToken;
          if (refreshed.newRefreshToken) activeRefresh = refreshed.newRefreshToken;
          if (refreshed.newScopes) effectiveScopes = refreshed.newScopes;
          refreshedOutcome = refreshed;
          info = await fetchTikTokUserInfoScoped(activeAccess, effectiveScopes);
        } else {
          throw err;
        }
      }

      const metadataPatch: Record<string, unknown> = {};
      if (info.user) metadataPatch.account = info.user;
      if (info.scopeLimited) metadataPatch.scopeLimited = true;

      return {
        status: "connected",
        lastError: null,
        metadataPatch,
        lastSyncAt: new Date(),
        newAccessToken: refreshedOutcome ? refreshedOutcome.newAccessToken : undefined,
        newRefreshToken: refreshedOutcome ? refreshedOutcome.newRefreshToken ?? undefined : undefined,
        newTokenExpiresAt: refreshedOutcome ? refreshedOutcome.newTokenExpiresAt ?? null : undefined,
        newScopes: refreshedOutcome ? refreshedOutcome.newScopes ?? undefined : undefined,
        historyEntry: {
          status: "connected",
          synced_at: new Date().toISOString(),
          campaigns: 0,
          driver: "tiktok",
        },
      };
    } catch (err) {
      const safe = errorToSafeMessage(err, "TikTok sync failed.");
      const needsReauth = err instanceof IntegrationError ? err.needsReauth : false;
      if (needsReauth) return reauthOutcome(safe);
      return {
        status: "connected",
        lastError: safe,
        nonFatalFailure: true,
        failureMessage: safe,
        historyEntry: {
          status: "connected",
          synced_at: new Date().toISOString(),
          campaigns: 0,
          driver: "tiktok",
          error: safe,
        },
      };
    }
  }

  async refresh(connection: ConnectionEntity, tokens: TokenContext): Promise<RefreshOutcome> {
    void connection;
    if (!tokens.refreshToken) {
      return {
        ok: false,
        needsReauth: true,
        lastError: "No TikTok refresh token stored. Reconnect the account to refresh tokens.",
        reason: "no_refresh_token",
      };
    }
    const cfg = getTikTokConfig();
    if (!cfg.configured) {
      return {
        ok: false,
        needsReauth: false,
        transient: true,
        lastError: "TikTok OAuth is not configured on the server.",
        reason: "not_configured",
      };
    }

    const result = await refreshTikTokToken(tokens.refreshToken, cfg);
    if (!result.ok || !result.bundle) {
      return {
        ok: false,
        needsReauth: result.needsReauth,
        lastError: result.errorMessage || "TikTok token refresh failed.",
        reason: result.transient ? "transient" : "invalid_grant",
      };
    }
    const b = result.bundle;
    return {
      ok: true,
      needsReauth: false,
      newAccessToken: b.accessToken,
      newRefreshToken: b.refreshToken,
      newTokenExpiresAt: b.expiresInSeconds ? new Date(Date.now() + b.expiresInSeconds * 1000) : null,
      newScopes: b.grantedScopes,
      lastError: null,
    };
  }

  async publish(connection: ConnectionEntity, tokens: TokenContext, payload: PublishPayload): Promise<PublishResult> {
    if (!tokens.accessToken) {
      throw new Error("TikTok connection needs reconnection before publishing.");
    }
    return publishToTikTok(connection, tokens.accessToken, connection.scopes ?? [], payload);
  }

  async revoke(_connection: ConnectionEntity, tokens: TokenContext): Promise<RevokeOutcome> {
    const cfg = getTikTokConfig();
    if (!tokens.accessToken) return { attempted: false, revoked: false, skippedReason: "no_token" };
    if (!cfg.configured) return { attempted: false, revoked: false, skippedReason: "not_configured" };
    try {
      await revokeTikTokTokenRequest(tokens.accessToken, cfg);
      return { attempted: true, revoked: true };
    } catch (err) {
      return { attempted: true, revoked: false, error: errorToSafeMessage(err, "TikTok token revocation failed.") };
    }
  }
}
