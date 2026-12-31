import "server-only";

import { and, count, desc, eq, gt, type SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import { aiCreditTransactions, users } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { forbidden } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { paginationMeta, parsePagination } from "@/server/http/pagination";
import { fieldError, uuidParam } from "@/server/http/validate";
import { serializeAiCreditTransaction } from "@/server/serializers";
import { recordAudit } from "@/server/audit";
import { logger } from "@/server/logger";

/**
 * Credit accounting model (preserved from legacy):
 * - Credits are per user (`users.ai_credits_used` / `users.ai_credits_limit`).
 * - Copilot charges 1 credit on the calling user on success, before saving chat/creative/calendar rows.
 * - Job brief generation (`jobBrief`) does not consume credits (legacy MarketplaceController::aiBrief).
 * - Monthly reset zeroes `ai_credits_used` for users with usage > 0 (legacy ResetMonthlyAiCredits, scheduled
 *   monthlyOn(1, '00:10')->withoutOverlapping()).
 *
 * Credit transactions (`ai_credit_transactions`) provide an immutable audit ledger for every delta/limit change,
 * always committed in the same DB transaction as the balance change.
 */
export function remainingCredits(used: number, limit: number): number {
  return Math.max(0, limit - used);
}

export function assertUserHasCredits(used: number, limit: number): void {
  if (used >= limit) {
    throw new AppError({
      message: "AI credit limit reached. Ask an admin to adjust your plan or limit.",
      status: 429,
      code: "RATE_LIMITED",
    });
  }
}

export async function resetMonthlyAiCredits(opts?: { actor?: SessionActor | null; trigger?: string }) {
  const trigger = opts?.trigger ?? "manual";
  const db = getDb();

  const result = await db.transaction(async (tx) => {
    // Equivalent to ->withoutOverlapping(): serializes concurrent monthly reset executions in Postgres.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('rawijli'), hashtext('monthly_ai_credit_reset'))`);

    const rows = await tx
      .select()
      .from(users)
      .where(gt(users.aiCreditsUsed, 0))
      .orderBy(users.id)
      .for("update");

    const now = new Date();
    if (rows.length > 0) {
      const ledgerValues: Array<typeof aiCreditTransactions.$inferInsert> = [];
      for (const row of rows) {
        await tx.update(users).set({ aiCreditsUsed: 0, updatedAt: now }).where(eq(users.id, row.id));
        ledgerValues.push({
          userId: row.id,
          workspaceId: row.workspaceId ?? null,
          actorId: opts?.actor?.id ?? null,
          type: "reset",
          delta: -row.aiCreditsUsed,
          limitDelta: 0,
          usedAfter: 0,
          limitAfter: row.aiCreditsLimit,
          reason: "monthly_reset",
          metadata: { trigger },
        });
      }
      await tx.insert(aiCreditTransactions).values(ledgerValues);
    }

    await recordAudit(tx, opts?.actor ?? { id: null, role: "system" }, {
      action: "ai.credits_monthly_reset",
      entityType: "user",
      entityId: null,
      summary: `Monthly AI credits reset (${rows.length} users)`,
      metadata: { users: rows.length, trigger },
    });

    return { reset: rows.length };
  });

  logger.info("Monthly AI credits reset", { users: result.reset, trigger });
  return result;
}

export async function getAiCreditsOverview(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();

  const userIdParam = (searchParams.get("userId") ?? "").trim();
  let targetUserId: string | null = null;
  if (userIdParam) {
    targetUserId = uuidParam(userIdParam, "User");
    if (actor.role !== "admin" && targetUserId !== actor.id) throw forbidden();
  } else if (actor.role !== "admin") {
    targetUserId = actor.id;
  }

  let targetUser: { id: string; aiCreditsUsed: number; aiCreditsLimit: number } | null = null;
  if (targetUserId) {
    const rows = await db
      .select({ id: users.id, aiCreditsUsed: users.aiCreditsUsed, aiCreditsLimit: users.aiCreditsLimit })
      .from(users)
      .where(eq(users.id, targetUserId))
      .limit(1);
    if (!rows[0]) throw new AppError({ message: "User not found", status: 404, code: "NOT_FOUND" });
    targetUser = rows[0];
  }

  const conditions: SQL[] = [];
  if (targetUserId) conditions.push(eq(aiCreditTransactions.userId, targetUserId));
  const typeFilter = (searchParams.get("type") ?? "").trim();
  if (typeFilter) {
    if (typeFilter.length > 30) throw fieldError("type", "Invalid credit transaction type");
    conditions.push(eq(aiCreditTransactions.type, typeFilter));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(aiCreditTransactions).where(where),
    db
      .select()
      .from(aiCreditTransactions)
      .where(where)
      .orderBy(desc(aiCreditTransactions.createdAt), desc(aiCreditTransactions.id))
      .limit(perPage)
      .offset(offset),
  ]);

  return {
    user: targetUser
      ? {
          id: targetUser.id,
          used: targetUser.aiCreditsUsed,
          limit: targetUser.aiCreditsLimit,
          remaining: remainingCredits(targetUser.aiCreditsUsed, targetUser.aiCreditsLimit),
        }
      : null,
    items: rows.map(serializeAiCreditTransaction),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}
