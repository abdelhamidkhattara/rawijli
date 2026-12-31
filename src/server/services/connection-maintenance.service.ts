import "server-only";

import { and, asc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import { connections } from "@/server/db/schema";
import { logger } from "@/server/logger";
import { errorToSafeMessage } from "@/server/integrations/errors";
import { getLiveMetaConnector, getLiveTikTokConnector } from "@/server/integrations/registry";
import {
  decryptRowTokens,
  persistRefreshOutcome,
  persistSyncOutcome,
  toConnectionEntity,
} from "./connection-store";
import type { SessionActor } from "@/server/auth/session";

type AuditActor = SessionActor | { id: null; role: "system" };

async function tryAdvisoryLock(
  tx: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> },
  lockName: string,
): Promise<boolean> {
  const result = await tx.execute(
    sql`select pg_try_advisory_xact_lock(hashtext('rawijli'), hashtext(${lockName})) as locked`,
  );
  const rows: Array<{ locked?: boolean }> = Array.isArray(result)
    ? (result as Array<{ locked?: boolean }>)
    : (((result as { rows?: Array<{ locked?: boolean }> })?.rows ?? []) as Array<{ locked?: boolean }>);
  return Boolean(rows[0]?.locked);
}

/**
 * Port of legacy RefreshConnectionTokens job (scheduled dailyAt('02:00')->withoutOverlapping()):
 * Selects live connected connections with token_expires_at <= now()+2 days and refreshes tokens via connector.
 * `withoutOverlapping` parity via Postgres transaction-scoped try advisory lock (skipped if already running).
 */
export async function refreshExpiringConnectionTokens(actor: AuditActor) {
  const db = getDb();
  const horizon = new Date(Date.now() + 2 * 86_400_000);

  return db.transaction(async (tx) => {
    const locked = await tryAdvisoryLock(tx, "refresh_connection_tokens");
    if (!locked) {
      logger.info("Token refresh job skipped — already running (withoutOverlapping)");
      return { skipped: true, checked: 0, refreshed: 0, failed: 0 };
    }

    const candidates = await tx
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.status, "connected"),
          eq(connections.driver, "live"),
          isNotNull(connections.tokenExpiresAt),
          lte(connections.tokenExpiresAt, horizon),
        ),
      )
      .orderBy(asc(connections.tokenExpiresAt), asc(connections.id));

    let refreshed = 0;
    let failed = 0;
    for (const row of candidates) {
      try {
        // Savepoint per connection so one failure cannot roll back other refreshed tokens.
        const ok = await tx.transaction(async (nested) => {
          const outcome =
            row.platform === "meta"
              ? await getLiveMetaConnector().refresh(toConnectionEntity(row), decryptRowTokens(row))
              : await getLiveTikTokConnector().refresh(toConnectionEntity(row), decryptRowTokens(row));
          await persistRefreshOutcome(nested, actor, row, outcome);
          return outcome.ok;
        });
        if (ok) refreshed += 1;
        else failed += 1;
      } catch (err) {
        failed += 1;
        logger.warn("Connection token refresh job row failed", {
          connectionId: row.id,
          platform: row.platform,
          error: errorToSafeMessage(err, "refresh job failed"),
        });
      }
    }

    logger.info("Connection token refresh job completed", {
      checked: candidates.length,
      refreshed,
      failed,
    });

    return { skipped: false, checked: candidates.length, refreshed, failed };
  });
}

/**
 * Port of legacy SyncConnectedAccounts job (scheduled everyThirtyMinutes()->withoutOverlapping()):
 * Syncs live connected connections, updating metadata/spend, sync_history (max 20), error flags and audit logs.
 */
export async function syncConnectedLiveAccounts(actor: AuditActor) {
  const db = getDb();

  return db.transaction(async (tx) => {
    const locked = await tryAdvisoryLock(tx, "sync_connected_accounts");
    if (!locked) {
      logger.info("Connection sync job skipped — already running (withoutOverlapping)");
      return { skipped: true, checked: 0, succeeded: 0, failed: 0, needsReauth: 0 };
    }

    const candidates = await tx
      .select()
      .from(connections)
      .where(and(eq(connections.status, "connected"), eq(connections.driver, "live")))
      .orderBy(asc(connections.id));

    let succeeded = 0;
    let failed = 0;
    let needsReauth = 0;

    for (const row of candidates) {
      try {
        const outcome = await tx.transaction(async (nested) => {
          const result =
            row.platform === "meta"
              ? await getLiveMetaConnector().sync(toConnectionEntity(row), decryptRowTokens(row))
              : await getLiveTikTokConnector().sync(toConnectionEntity(row), decryptRowTokens(row));
          await persistSyncOutcome(nested, actor, row, result);
          return result;
        });
        if (outcome.status === "needs_reauth") needsReauth += 1;
        else if (outcome.nonFatalFailure) failed += 1;
        else succeeded += 1;
      } catch (err) {
        failed += 1;
        // Legacy SyncConnectedAccounts logs 'Connection sync failed' with connection_id, platform and error.
        logger.warn("Connection sync failed", {
          connection_id: row.id,
          platform: row.platform,
          error: errorToSafeMessage(err, "sync failed"),
        });
      }
    }

    logger.info("Connection sync job completed", {
      checked: candidates.length,
      succeeded,
      failed,
      needsReauth,
    });

    return { skipped: false, checked: candidates.length, succeeded, failed, needsReauth };
  });
}
