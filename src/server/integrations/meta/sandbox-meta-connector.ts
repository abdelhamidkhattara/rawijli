import "server-only";

import { randomBytes } from "node:crypto";
import { SANDBOX_CATALOG } from "../sandbox-catalog";
import type { MetaConnector } from "../contracts";
import type {
  ConnectionEntity,
  ConnectorAccount,
  PublishPayload,
  PublishResult,
  RefreshOutcome,
  RevokeOutcome,
  SyncOutcome,
  TokenContext,
} from "../types";

/**
 * Sandbox Meta connector — intended development behavior (deterministic sandbox catalog,
 * simulated local sync success, no external HTTP calls ever).
 */
export class SandboxMetaConnector implements MetaConnector {
  async accounts(kind: string): Promise<ConnectorAccount[]> {
    const items = SANDBOX_CATALOG[kind as keyof typeof SANDBOX_CATALOG];
    if (!items || items[0]?.platform !== "meta") return [];
    return items.map((a) => ({ externalId: a.externalId, name: a.name, scopes: [...a.scopes] }));
  }

  async sync(_connection: ConnectionEntity, _tokens: TokenContext): Promise<SyncOutcome> {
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

  async publish(connection: ConnectionEntity, _tokens: TokenContext, _payload: PublishPayload): Promise<PublishResult> {
    return {
      reference: `sandbox_meta_${randomBytes(8).toString("hex")}`,
      status: "published",
      channel: connection.kind,
      driver: "sandbox",
    };
  }

  async revoke(_connection: ConnectionEntity, _tokens: TokenContext): Promise<RevokeOutcome> {
    return { attempted: false, revoked: false, skippedReason: "sandbox_driver" };
  }
}
