import "server-only";

import { randomBytes } from "node:crypto";
import { SANDBOX_CATALOG } from "../sandbox-catalog";
import type { TikTokConnector } from "../contracts";
import type {
  ConnectionEntity,
  PublishPayload,
  PublishResult,
  RefreshOutcome,
  RevokeOutcome,
  SyncOutcome,
  TokenContext,
} from "../types";

/** Sandbox TikTok connector — intended development behavior, zero external HTTP calls. */
export class SandboxTikTokConnector implements TikTokConnector {
  async accounts() {
    return SANDBOX_CATALOG.tiktok_account.map((a) => ({
      externalId: a.externalId,
      name: a.name,
      scopes: [...a.scopes],
    }));
  }

  async sync(connection: ConnectionEntity, _tokens: TokenContext): Promise<SyncOutcome> {
    void connection;
    const nowIso = new Date().toISOString();
    return {
      status: "connected",
      lastError: null,
      lastSyncAt: new Date(),
      historyEntry: {
        status: "connected",
        synced_at: nowIso,
        campaigns: 0,
        driver: "sandbox",
      },
    };
  }

  async refresh(_connection: ConnectionEntity, _tokens: TokenContext): Promise<RefreshOutcome> {
    return { ok: true, needsReauth: false };
  }

  async publish(_connection: ConnectionEntity, _tokens: TokenContext, _payload: PublishPayload): Promise<PublishResult> {
    return {
      reference: `sandbox_tiktok_${randomBytes(8).toString("hex")}`,
      status: "published",
      driver: "sandbox",
    };
  }

  async revoke(_connection: ConnectionEntity, _tokens: TokenContext): Promise<RevokeOutcome> {
    return { attempted: false, revoked: false, skippedReason: "sandbox_driver" };
  }
}
