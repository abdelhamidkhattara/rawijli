import "server-only";

import { eq, sql } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import type { Db } from "@/server/db/drizzle";
import { campaigns, connections } from "@/server/db/schema";
import type * as schema from "@/server/db/schema";
import { decryptSecret, encryptSecret } from "@/server/crypto/secrets";
import { recordAudit } from "@/server/audit";
import type { SessionActor } from "@/server/auth/session";
import { getTikTokConfig } from "@/server/integrations/config";
import type { ConnectionEntity, RefreshOutcome, SyncOutcome, TokenContext } from "@/server/integrations/types";

export type ConnectionRow = InferSelectModel<typeof schema.connections>;
export type TxHandle = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function toConnectionEntity(row: ConnectionRow): ConnectionEntity {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    platform: row.platform,
    kind: row.kind,
    name: row.name,
    externalId: row.externalId,
    status: row.status,
    driver: row.driver,
    tokenExpiresAt: row.tokenExpiresAt ?? null,
    scopes: row.scopes ?? null,
    metadata: row.metadata ?? {},
  };
}

/** Decrypts v1 AES-GCM token columns; legacy/plaintext seed markers safely yield null (treated as no valid token). */
export function decryptTokenValue(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("v1.")) return null;
  return decryptSecret(value);
}

export function decryptRowTokens(row: ConnectionRow): TokenContext {
  return {
    accessToken: decryptTokenValue(row.accessTokenEncrypted),
    refreshToken: decryptTokenValue(row.refreshTokenEncrypted),
  };
}

export function prependSyncHistory(
  existing: Array<Record<string, unknown>> | null | undefined,
  entry: Record<string, unknown>,
): Array<Record<string, unknown>> {
  return [entry, ...(Array.isArray(existing) ? existing : [])].slice(0, 20);
}

export function computeTikTokCapabilities(grantedScopes: string[]): Record<string, boolean> {
  const set = new Set(grantedScopes);
  return {
    profile: set.has("user.info.basic"),
    publishVideo: set.has("video.publish"),
    // Login Kit OAuth scopes never grant TikTok Marketing API advertising access.
    ads: false,
  };
}

export function computeTikTokMissingScopes(grantedScopes: string[]): string[] {
  const set = new Set(grantedScopes);
  return getTikTokConfig().scopes.filter((s) => !set.has(s));
}

export async function workspaceCampaignSpendSum(dbOrTx: Pick<Db, "select">, connectionId: string): Promise<number> {
  const spendRows = await dbOrTx
    .select({ total: sql<string>`coalesce(sum(${campaigns.spend}), 0)` })
    .from(campaigns)
    .where(eq(campaigns.connectionId, connectionId));
  const spend = Number(spendRows[0]?.total ?? 0);
  return Number.isFinite(spend) ? spend : 0;
}

/**
 * Applies a connector SyncOutcome inside a DB transaction: updates row fields, encrypted tokens (if refreshed),
 * metadata, capped sync_history and writes an audit log — never writes plaintext tokens.
 */
export async function persistSyncOutcome(
  tx: TxHandle,
  actor: SessionActor | { id: null; role: "system" },
  rowInput: ConnectionRow,
  outcome: SyncOutcome,
): Promise<ConnectionRow> {
  const currentRows = await tx.select().from(connections).where(eq(connections.id, rowInput.id)).limit(1);
  const row = currentRows[0] ?? rowInput;
  const now = new Date();
  const patch: Partial<ConnectionRow> = {
    status: outcome.status,
    lastError: outcome.lastError,
    updatedAt: now,
  };

  if (outcome.status === "connected" && !outcome.nonFatalFailure) {
    patch.lastSyncAt = outcome.lastSyncAt ?? now;
  }

  if (outcome.spend30d !== undefined) {
    patch.spend30d = (Number.isFinite(outcome.spend30d) ? outcome.spend30d : 0).toFixed(2);
  } else if (row.driver === "sandbox" && outcome.status === "connected") {
    const spend = await workspaceCampaignSpendSum(tx, row.id);
    patch.spend30d = spend.toFixed(2);
  }

  if (outcome.newAccessToken) {
    patch.accessTokenEncrypted = encryptSecret(outcome.newAccessToken);
  }
  if (outcome.newRefreshToken !== undefined && outcome.newRefreshToken !== null) {
    patch.refreshTokenEncrypted = encryptSecret(outcome.newRefreshToken);
  }
  if (outcome.newTokenExpiresAt !== undefined) {
    patch.tokenExpiresAt = outcome.newTokenExpiresAt;
  }

  let metadata: Record<string, unknown> = { ...(row.metadata ?? {}), ...(outcome.metadataPatch ?? {}) };
  if (outcome.newScopes) {
    patch.scopes = outcome.newScopes;
    if (row.platform === "tiktok") {
      metadata = {
        ...metadata,
        missing_scopes: computeTikTokMissingScopes(outcome.newScopes),
        capabilities: computeTikTokCapabilities(outcome.newScopes),
      };
    }
  }
  patch.metadata = metadata;
  patch.syncHistory = prependSyncHistory(row.syncHistory, outcome.historyEntry);

  const [updated] = await tx.update(connections).set(patch).where(eq(connections.id, row.id)).returning();
  const saved = updated ?? row;

  if (outcome.refreshedDuringSync) {
    await recordAudit(tx, actor, {
      action: "connection.token_refreshed",
      entityType: "connection",
      entityId: row.id,
      workspaceId: row.workspaceId,
      summary: `Refreshed ${row.platform} access token during sync`,
      metadata: { platform: row.platform, externalId: row.externalId },
    });
  }

  if (outcome.status === "connected" && !outcome.nonFatalFailure) {
    await recordAudit(tx, actor, {
      action: "connection.synced",
      entityType: "connection",
      entityId: row.id,
      workspaceId: row.workspaceId,
      summary: `Synced ${row.platform} connection ${row.name}`,
      metadata: {
        platform: row.platform,
        kind: row.kind,
        externalId: row.externalId,
        driver: row.driver,
        spend30d: saved.spend30d,
      },
    });
  } else {
    await recordAudit(tx, actor, {
      action: "connection.sync_failed",
      entityType: "connection",
      entityId: row.id,
      workspaceId: row.workspaceId,
      summary: `Sync failed for ${row.platform} connection ${row.name}`,
      metadata: {
        platform: row.platform,
        kind: row.kind,
        externalId: row.externalId,
        driver: row.driver,
        statusAfter: outcome.status,
        error: outcome.lastError ?? outcome.failureMessage ?? "Sync failed",
      },
    });
  }

  return saved;
}

/**
 * Applies a token refresh outcome inside a DB transaction.
 * Rotated refresh tokens are always stored encrypted. On permanent failure marks needs_reauth per policy.
 */
export async function persistRefreshOutcome(
  tx: TxHandle,
  actor: SessionActor | { id: null; role: "system" },
  rowInput: ConnectionRow,
  outcome: RefreshOutcome,
): Promise<ConnectionRow> {
  const currentRows = await tx.select().from(connections).where(eq(connections.id, rowInput.id)).limit(1);
  const row = currentRows[0] ?? rowInput;
  const now = new Date();
  const patch: Partial<ConnectionRow> = { updatedAt: now };

  if (outcome.ok && outcome.newAccessToken) {
    patch.accessTokenEncrypted = encryptSecret(outcome.newAccessToken);
    if (outcome.newRefreshToken !== undefined && outcome.newRefreshToken !== null) {
      patch.refreshTokenEncrypted = encryptSecret(outcome.newRefreshToken);
    }
    if (outcome.newTokenExpiresAt !== undefined) patch.tokenExpiresAt = outcome.newTokenExpiresAt;
    patch.status = row.status === "disconnected" ? row.status : "connected";
    patch.lastError = null;

    let metadata: Record<string, unknown> = { ...(row.metadata ?? {}) };
    if (outcome.newScopes) {
      patch.scopes = outcome.newScopes;
      if (row.platform === "tiktok") {
        metadata = {
          ...metadata,
          missing_scopes: computeTikTokMissingScopes(outcome.newScopes),
          capabilities: computeTikTokCapabilities(outcome.newScopes),
        };
      }
    }
    patch.metadata = metadata;
    patch.syncHistory = prependSyncHistory(row.syncHistory, {
      status: patch.status,
      at: now.toISOString(),
      driver: "live",
      event: "token_refreshed",
    });

    const [updated] = await tx.update(connections).set(patch).where(eq(connections.id, row.id)).returning();
    await recordAudit(tx, actor, {
      action: "connection.token_refreshed",
      entityType: "connection",
      entityId: row.id,
      workspaceId: row.workspaceId,
      summary: `Refreshed ${row.platform} access token`,
      metadata: {
        platform: row.platform,
        externalId: row.externalId,
        tokenExpiresAt: updated?.tokenExpiresAt ? updated.tokenExpiresAt.toISOString() : null,
      },
    });
    return updated ?? row;
  }

  patch.status = outcome.needsReauth && row.status !== "disconnected" ? "needs_reauth" : row.status;
  patch.lastError = outcome.lastError || "Token refresh failed.";
  patch.syncHistory = prependSyncHistory(row.syncHistory, {
    status: patch.status,
    at: now.toISOString(),
    driver: "live",
    event: "token_refresh_failed",
    error: patch.lastError,
  });

  const [updated] = await tx.update(connections).set(patch).where(eq(connections.id, row.id)).returning();
  await recordAudit(tx, actor, {
    action: "connection.refresh_failed",
    entityType: "connection",
    entityId: row.id,
    workspaceId: row.workspaceId,
    summary: `Token refresh failed for ${row.platform} connection ${row.name}`,
    metadata: {
      platform: row.platform,
      externalId: row.externalId,
      needsReauth: outcome.needsReauth,
      transient: Boolean(outcome.transient),
      reason: outcome.reason ?? null,
      error: patch.lastError,
    },
  });
  return updated ?? row;
}
