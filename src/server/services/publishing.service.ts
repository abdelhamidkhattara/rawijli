import "server-only";

import { and, asc, eq, lt, or } from "drizzle-orm";
import postgres from "postgres";
import { getDb } from "@/server/db/drizzle";
import { getDatabaseUrl } from "@/server/db/client";
import { calendarItems, connections, creatives, publishingAttempts } from "@/server/db/schema";
import { recordAudit } from "@/server/audit";
import { logger } from "@/server/logger";
import { errorToSafeMessage } from "@/server/integrations/errors";
import type { PublishPayload, PublishResult } from "@/server/integrations/types";
import { getLiveMetaConnector, getLiveTikTokConnector } from "@/server/integrations/registry";
import { SandboxMetaConnector } from "@/server/integrations/meta/sandbox-meta-connector";
import { SandboxTikTokConnector } from "@/server/integrations/tiktok/sandbox-tiktok-connector";
import type { MetaConnector, TikTokConnector } from "@/server/integrations/contracts";
import { decryptRowTokens, toConnectionEntity } from "./connection-store";
import type { SessionActor } from "@/server/auth/session";

type MaintenanceActor = SessionActor | { id: null; role: "system" };
type CalendarRow = typeof calendarItems.$inferSelect;

/**
 * Converts a wall-clock `YYYY-MM-DD` + `HH:mm` in `timeZone` to the corresponding UTC instant.
 * Uses Intl.DateTimeFormat round-trip offset correction so DST offsets are honored without extra deps.
 */
export function scheduledInstantUtc(dateStr: string, timeStr: string, timeZone: string): Date | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(timeStr);
  if (!dm || !tm) return null;
  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  const hour = Number(tm[1]);
  const minute = Number(tm[2]);
  const second = tm[3] ? Number(tm[3]) : 0;

  let tz = timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }

  const desiredWall = Date.UTC(year, month - 1, day, hour, minute, second);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  let guess = desiredWall;
  for (let i = 0; i < 3; i++) {
    const parts = fmt.formatToParts(new Date(guess));
    const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const renderedWall = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour") % 24, pick("minute"), pick("second"));
    const diff = desiredWall - renderedWall;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

function connectorFor(platform: string, driver: string): { connector: MetaConnector | TikTokConnector; driverLabel: string; sandbox: boolean } {
  if (driver === "sandbox") {
    return platform === "tiktok"
      ? { connector: new SandboxTikTokConnector(), driverLabel: "sandbox", sandbox: true }
      : { connector: new SandboxMetaConnector(), driverLabel: "sandbox", sandbox: true };
  }
  return platform === "tiktok"
    ? { connector: getLiveTikTokConnector(), driverLabel: "live", sandbox: false }
    : { connector: getLiveMetaConnector(), driverLabel: "live", sandbox: false };
}

export async function publishCalendarItemById(itemId: string, actor: MaintenanceActor) {
  const db = getDb();
  const rows = await db.select().from(calendarItems).where(eq(calendarItems.id, itemId)).limit(1);
  const item = rows[0];
  if (!item) return { outcome: "skipped" as const, reason: "not_found", itemId };
  if (item.status !== "scheduled") {
    return { outcome: "skipped" as const, reason: "not_scheduled", itemId, status: item.status };
  }

  const idempotencyKey = `calendar:${item.id}:${item.date}:${item.time}`;
  const staleBefore = new Date(Date.now() - 5 * 60_000);
  const claimed = await db
    .insert(publishingAttempts)
    .values({ calendarItemId: item.id, idempotencyKey, status: "processing" })
    .onConflictDoUpdate({
      target: publishingAttempts.idempotencyKey,
      set: { status: "processing", error: null, updatedAt: new Date() },
      where: or(
        eq(publishingAttempts.status, "failed"),
        and(eq(publishingAttempts.status, "processing"), lt(publishingAttempts.updatedAt, staleBefore)),
      ),
    })
    .returning();
  const attempt = claimed[0];
  if (!attempt) {
    const existingRows = await db
      .select()
      .from(publishingAttempts)
      .where(eq(publishingAttempts.idempotencyKey, idempotencyKey))
      .limit(1);
    const existing = existingRows[0];
    if (existing?.status === "published") {
      return { outcome: "skipped" as const, reason: "already_published", itemId, attemptId: existing.id };
    }
    return { outcome: "skipped" as const, reason: "in_progress", itemId, attemptId: existing?.id ?? null };
  }

  const markFailed = async (message: string) => {
    const safe = message.slice(0, 1000);
    await db.transaction(async (tx) => {
      await tx
        .update(calendarItems)
        .set({ status: "failed", lastError: safe, updatedAt: new Date() })
        .where(and(eq(calendarItems.id, item.id), eq(calendarItems.status, "scheduled")));
      if (attempt) {
        await tx
          .update(publishingAttempts)
          .set({ status: "failed", error: safe, updatedAt: new Date() })
          .where(eq(publishingAttempts.id, attempt.id));
      }
      await recordAudit(tx, actor, {
        action: "calendar.publish_failed",
        entityType: "calendar_item",
        entityId: item.id,
        workspaceId: item.workspaceId,
        summary: item.title,
        metadata: { error: safe, idempotencyKey },
      });
    });
    return { outcome: "failed" as const, itemId, error: safe };
  };

  const expectedKind = item.channel === "instagram" ? "profile" : item.channel === "facebook" ? "page" : "tiktok_account";
  const connRows = await db
    .select()
    .from(connections)
    .where(and(eq(connections.workspaceId, item.workspaceId), eq(connections.kind, expectedKind), eq(connections.status, "connected")))
    .orderBy(asc(connections.createdAt))
    .limit(1);
  const connection = connRows[0];
  if (!connection) {
    logger.warn("Calendar item publish failed", { itemId: item.id, error: `Missing connected ${expectedKind} connection` });
    return markFailed(`Connect the required ${expectedKind} social account first.`);
  }

  let creativePath: string | null = null;
  if (item.creativeId) {
    const cr = await db.select({ path: creatives.path }).from(creatives).where(eq(creatives.id, item.creativeId)).limit(1);
    creativePath = cr[0]?.path ?? null;
  }

  const { connector, driverLabel, sandbox } = connectorFor(connection.platform, connection.driver);
  let result: PublishResult;
  try {
    // External network call happens OUTSIDE any DB transaction so locks are never held across HTTP I/O.
    const payload: PublishPayload = {
      title: item.title,
      caption: item.caption,
      path: creativePath,
    };
    result = await connector.publish(toConnectionEntity(connection), decryptRowTokens(connection), payload);
  } catch (err) {
    const msg = errorToSafeMessage(err, "Publishing failed.");
    logger.warn("Calendar item publish failed", { itemId: item.id, driver: driverLabel, error: msg });
    return markFailed(msg);
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    // Never overwrite a cancellation or manual publish that happened while the connector was running.
    await tx
      .update(calendarItems)
      .set({ status: "published", publishedAt: now, lastError: null, updatedAt: now })
      .where(and(eq(calendarItems.id, item.id), eq(calendarItems.status, "scheduled")));
    if (attempt) {
      await tx
        .update(publishingAttempts)
        .set({ status: "published", error: null, updatedAt: now })
        .where(eq(publishingAttempts.id, attempt.id));
    }
    await recordAudit(tx, actor, {
      action: "calendar.published",
      entityType: "calendar_item",
      entityId: item.id,
      workspaceId: item.workspaceId,
      summary: item.title,
      metadata: {
        reference: result.reference,
        driver: result.driver,
        driverLabel,
        isSandbox: sandbox,
        idempotencyKey,
      },
    });
  });

  return {
    outcome: "published" as const,
    itemId: item.id,
    reference: result.reference,
    driver: result.driver,
    isSandbox: sandbox,
    publishedAt: now.toISOString(),
  };
}

/**
 * Port of legacy PublishDueCalendarItems job (`everyMinute()->withoutOverlapping()`):
 * selects `scheduled` items, converts `date` + `time` in `item.timezone` to UTC and publishes those <= now.
 */
export async function publishDueCalendarItems(actor: MaintenanceActor) {
  const db = getDb();
  // Session-scoped advisory lock on a dedicated single-connection client so `withoutOverlapping` spans the
  // whole batch without holding Drizzle pool connections open across external HTTP calls.
  const lockClient = postgres(getDatabaseUrl(), { max: 1, prepare: false });
  let locked = false;
  try {
    const lockRows = await lockClient<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext('rawijli'), hashtext('publish_due_calendar_items')) as locked
    `;
    locked = Boolean(lockRows[0]?.locked);
    if (!locked) {
      logger.info("Publish due calendar job skipped — already running (withoutOverlapping)");
      return { skipped: true, checked: 0, due: 0, published: 0, failed: 0, skippedItems: 0, results: [] as unknown[] };
    }

    const candidates: CalendarRow[] = await db
      .select()
      .from(calendarItems)
      .where(eq(calendarItems.status, "scheduled"))
      .orderBy(asc(calendarItems.date), asc(calendarItems.time));

    const now = Date.now();
    const dueItems = candidates.filter((item) => {
      const due = scheduledInstantUtc(item.date, item.time, item.timezone);
      return due !== null && due.getTime() <= now;
    });

    const results: unknown[] = [];
    let published = 0;
    let failed = 0;
    let skippedItems = 0;

    for (const item of dueItems) {
      try {
        const outcome = await publishCalendarItemById(item.id, actor);
        results.push(outcome);
        if (outcome.outcome === "published") published += 1;
        else if (outcome.outcome === "failed") failed += 1;
        else skippedItems += 1;
      } catch (err) {
        // One item's unexpected failure never aborts the rest of the due batch; per-item attempt state remains idempotent.
        const msg = errorToSafeMessage(err, "Publishing failed.");
        failed += 1;
        logger.error("Calendar item publish threw inside due batch", { itemId: item.id, error: msg });
        results.push({ outcome: "failed" as const, itemId: item.id, error: msg });
      }
    }

    logger.info("Publish due calendar job completed", {
      checked: candidates.length,
      due: dueItems.length,
      published,
      failed,
      skippedItems,
    });

    return {
      skipped: false,
      checked: candidates.length,
      due: dueItems.length,
      published,
      failed,
      skippedItems,
      results,
    };
  } finally {
    if (locked) {
      try {
        await lockClient`select pg_advisory_unlock(hashtext('rawijli'), hashtext('publish_due_calendar_items'))`;
      } catch {
        // Closing the connection releases session advisory locks regardless.
      }
    }
    await lockClient.end({ timeout: 2 });
  }
}
