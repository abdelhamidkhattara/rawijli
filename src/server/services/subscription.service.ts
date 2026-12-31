import "server-only";

import { randomUUID } from "node:crypto";
import { and, desc, eq, ilike, inArray, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { subscriptions, transactions, users, workspaces } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertRole, assertWorkspaceOwner } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeSubscription } from "@/server/serializers";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { getPaymentProvider, getPaymentProviderStatus } from "@/server/payments/registry";
import { recordAudit } from "@/server/audit";
import { notifyUsers } from "@/server/notifications";
import { logger } from "@/server/logger";

/** Exact legacy plan prices (AuthController::register and /pricing tiers). */
export const PLAN_MONTHLY_USD: Record<"starter" | "growth" | "scale", number> = {
  starter: 49,
  growth: 149,
  scale: 399,
};

const PLAN_VALUES = ["starter", "growth", "scale"] as const;
const SUB_STATUS_VALUES = ["trialing", "active", "cancelled"] as const;

const checkoutSchema = z.object({
  workspaceId: uuidSchema,
  plan: z.enum(PLAN_VALUES),
});

/**
 * Owner plan selection / change (sandbox PaymentProvider::subscribe).
 * - Never records a 'paid' charge: the ledger intent transaction is written with status 'pending' and amount,
 *   flagged metadata.isSandbox=true, and the simulated subscription status from SandboxPaymentProvider.
 * - Subscription row is marked status='active' (simulated, per SandboxPaymentProvider::subscribe result)
 *   with a 30-day period end and plan monthly price; UI clearly labels it as sandbox/simulated.
 */
export async function changeOwnerSubscriptionPlan(actor: SessionActor, input: unknown) {
  assertRole(actor, ["owner"]);
  const data = checkoutSchema.parse(input);
  const payments = getPaymentProvider(); // throws 503 if a non-sandbox PAYMENT_PROVIDER is requested
  await assertWorkspaceOwner(actor, data.workspaceId);

  const db = getDb();
  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, data.workspaceId)).limit(1);
  const workspace = wsRows[0];
  if (!workspace) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const now = new Date();
  const amount = PLAN_MONTHLY_USD[data.plan];

  const result = await db.transaction(async (tx) => {
    const prevRows = await tx.select().from(subscriptions).where(eq(subscriptions.workspaceId, workspace.id)).limit(1);
    const prev = prevRows[0] ?? null;

    const paymentResult = payments.subscribe(data.plan, `${workspace.id}_${randomUUID()}`);
    const paymentStatus = getPaymentProviderStatus();
    const nextStatus = paymentResult.status;
    const periodEnd = new Date(now.getTime() + 30 * 86_400_000);

    let subscriptionRow: typeof subscriptions.$inferSelect;
    const subValues = {
      plan: data.plan,
      status: nextStatus,
      amount: amount.toFixed(2),
      currentPeriodEndsAt: periodEnd,
      updatedAt: now,
    };
    if (prev) {
      const [updated] = await tx.update(subscriptions).set(subValues).where(eq(subscriptions.id, prev.id)).returning();
      subscriptionRow = updated;
    } else {
      const [created] = await tx
        .insert(subscriptions)
        .values({ workspaceId: workspace.id, ...subValues })
        .returning();
      subscriptionRow = created;
    }

    // Ledger intent row: status 'pending' (never a fake paid transaction), reference from PaymentProvider.
    await tx.insert(transactions).values({
      workspaceId: workspace.id,
      contractId: null,
      type: "subscription",
      status: "pending",
      amount: amount.toFixed(2),
      currency: workspace.currency ?? "USD",
      providerReference: paymentResult.reference,
      metadata: {
        paymentDriver: paymentStatus.provider,
        isSandbox: paymentStatus.isSandbox,
        simulatedProviderStatus: paymentResult.status,
        plan: data.plan,
        previousPlan: prev?.plan ?? null,
        note: "Sandbox subscription simulation — no real payment or charge occurred",
      },
    });

    await tx
      .update(users)
      .set({ plan: data.plan, updatedAt: now })
      .where(eq(users.id, workspace.ownerId));

    await recordAudit(tx, actor, {
      action: "subscription.plan_changed",
      entityType: "subscription",
      entityId: subscriptionRow.id,
      workspaceId: workspace.id,
      summary: `Plan changed to ${data.plan} for workspace ${workspace.name}`,
      metadata: {
        before: prev ? { plan: prev.plan, status: prev.status, amount: Number(prev.amount) } : null,
        after: { plan: data.plan, status: subscriptionRow.status, amount },
        paymentDriver: paymentStatus.provider,
        isSandbox: paymentStatus.isSandbox,
        realCharge: false,
      },
    });

    return subscriptionRow;
  });

  return {
    subscription: serializeSubscription(result),
    billing: getPaymentProviderStatus(),
  };
}

const adminSubPatchSchema = z
  .object({
    plan: z.enum(PLAN_VALUES).optional(),
    status: z.enum(SUB_STATUS_VALUES).optional(),
    amount: z.coerce.number().min(0).max(10_000_000).optional(),
    currentPeriodEndsAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), "Provide at least one field");

export async function listAdminSubscriptions(actor: SessionActor, searchParams: URLSearchParams) {
  assertRole(actor, ["admin"]);
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();

  const conditions: SQL[] = [];
  const plan = (searchParams.get("plan") ?? "").trim();
  if (plan && plan !== "all") {
    if (!(PLAN_VALUES as readonly string[]).includes(plan)) throw fieldError("plan", "Expected starter, growth, or scale");
    conditions.push(eq(subscriptions.plan, plan as "starter" | "growth" | "scale"));
  }
  const status = (searchParams.get("status") ?? "").trim();
  if (status && status !== "all") {
    if (!(SUB_STATUS_VALUES as readonly string[]).includes(status)) throw fieldError("status", "Expected trialing, active, or cancelled");
    conditions.push(eq(subscriptions.status, status));
  }
  const wsRaw = (searchParams.get("workspaceId") ?? "").trim();
  if (wsRaw) conditions.push(eq(subscriptions.workspaceId, uuidParam(wsRaw, "Workspace")));
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(workspaces.name, `%${q}%`));

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const base = db
    .select({ subscription: subscriptions, workspaceName: workspaces.name, ownerEmail: users.email })
    .from(subscriptions)
    .innerJoin(workspaces, eq(workspaces.id, subscriptions.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId));

  const [totalRows, rows] = await Promise.all([
    db
      .select({ value: sql<string>`count(*)::int` })
      .from(subscriptions)
      .innerJoin(workspaces, eq(workspaces.id, subscriptions.workspaceId))
      .where(where),
    base
      .where(where)
      .orderBy(desc(subscriptions.createdAt))
      .limit(perPage)
      .offset(offset),
  ]);

  return {
    items: rows.map((r) => ({
      ...serializeSubscription(r.subscription),
      workspaceName: r.workspaceName,
      ownerEmail: r.ownerEmail,
    })),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function updateAdminSubscription(actor: SessionActor, idRaw: string, input: unknown) {
  assertRole(actor, ["admin"]);
  const data = adminSubPatchSchema.parse(input);
  const id = uuidParam(idRaw, "Subscription");
  const db = getDb();
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.id, id)).limit(1);
  const sub = rows[0];
  if (!sub) throw new AppError({ message: "Subscription not found", status: 404, code: "NOT_FOUND" });

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const patch: Partial<typeof subscriptions.$inferInsert> = { updatedAt: now };
    if (data.plan !== undefined) {
      patch.plan = data.plan;
      if (data.amount === undefined) patch.amount = PLAN_MONTHLY_USD[data.plan].toFixed(2);
    }
    if (data.status !== undefined) patch.status = data.status;
    if (data.amount !== undefined) patch.amount = data.amount.toFixed(2);
    if (data.currentPeriodEndsAt !== undefined) {
      patch.currentPeriodEndsAt = data.currentPeriodEndsAt ? new Date(data.currentPeriodEndsAt) : null;
    }

    const [row] = await tx.update(subscriptions).set(patch).where(eq(subscriptions.id, sub.id)).returning();

    if (data.plan !== undefined) {
      const wsRows = await tx.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, sub.workspaceId)).limit(1);
      if (wsRows[0]) {
        await tx.update(users).set({ plan: data.plan, updatedAt: now }).where(eq(users.id, wsRows[0].ownerId));
      }
    }

    const cancelledNow = data.status === "cancelled" && sub.status !== "cancelled";
    await recordAudit(tx, actor, {
      action: cancelledNow ? "subscription.cancelled" : "subscription.updated",
      entityType: "subscription",
      entityId: sub.id,
      workspaceId: sub.workspaceId,
      summary: cancelledNow ? "Subscription cancelled by admin" : "Admin updated subscription",
      metadata: {
        before: { plan: sub.plan, status: sub.status, amount: Number(sub.amount) },
        after: { plan: row.plan, status: row.status, amount: Number(row.amount) },
      },
    });
    return row;
  });

  return serializeSubscription(updated);
}

/** Exact port of Filament SubscriptionResource 'cancel' action (action + audit 'subscription.cancelled'). */
export async function cancelAdminSubscription(actor: SessionActor, idRaw: string) {
  assertRole(actor, ["admin"]);
  const id = uuidParam(idRaw, "Subscription");
  const db = getDb();
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.id, id)).limit(1);
  const sub = rows[0];
  if (!sub) throw new AppError({ message: "Subscription not found", status: 404, code: "NOT_FOUND" });
  if (sub.status === "cancelled") {
    throw new AppError({ message: "This subscription is already cancelled.", status: 409, code: "CONFLICT" });
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(subscriptions.id, sub.id))
      .returning();
    await recordAudit(tx, actor, {
      action: "subscription.cancelled",
      entityType: "subscription",
      entityId: sub.id,
      workspaceId: sub.workspaceId,
      summary: "Subscription cancelled by admin",
      metadata: { before: { status: sub.status }, after: { status: "cancelled" } },
    });
    return row;
  });
  return serializeSubscription(updated);
}

/**
 * Exact port of App\Jobs\ExpireSubscriptions (scheduled dailyAt('03:00')->withoutOverlapping()):
 * Trialing subscriptions past current_period_ends_at become 'cancelled' and the workspace owner receives
 * the exact 'Trial ended' notification with href '/pricing' (+ best-effort mail via Notifier port).
 */
export async function expireTrialingSubscriptions(actor: SessionActor | { id: null; role: "system" }) {
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const lockRes: unknown = await tx.execute(
      sql`select pg_try_advisory_xact_lock(hashtext('rawijli'), hashtext('expire_subscriptions')) as locked`,
    );
    const rows: Array<{ locked?: boolean }> = Array.isArray(lockRes)
      ? (lockRes as Array<{ locked?: boolean }>)
      : (((lockRes as { rows?: Array<{ locked?: boolean }> })?.rows ?? []) as Array<{ locked?: boolean }>);
    if (!rows[0]?.locked) {
      return { skipped: true, expired: 0 };
    }

    const now = new Date();
    const due = await tx
      .select({ subscription: subscriptions, workspace: workspaces })
      .from(subscriptions)
      .innerJoin(workspaces, eq(workspaces.id, subscriptions.workspaceId))
      .where(
        and(
          eq(subscriptions.status, "trialing"),
          sql`${subscriptions.currentPeriodEndsAt} IS NOT NULL`,
          lt(subscriptions.currentPeriodEndsAt, now),
        ),
      );

    if (due.length > 0) {
      const ids = due.map((d) => d.subscription.id);
      await tx.update(subscriptions).set({ status: "cancelled", updatedAt: now }).where(inArray(subscriptions.id, ids));
    }

    for (const item of due) {
      await notifyUsers(tx, [item.workspace.ownerId], {
        title: "Trial ended",
        body: "Your Rawijli trial has ended. Choose a plan to keep campaigns, connections, and approvals running.",
        href: "/pricing",
      });
      await recordAudit(tx, actor, {
        action: "subscription.expired",
        entityType: "subscription",
        entityId: item.subscription.id,
        workspaceId: item.workspace.id,
        summary: `Trial ended for workspace ${item.workspace.name}`,
        metadata: { previousStatus: "trialing", status: "cancelled" },
      });
    }

    return { skipped: false, expired: due.length };
  });

  if (result.skipped) logger.info("Expire subscriptions job skipped — already running (withoutOverlapping)");
  else logger.info("Expire subscriptions job completed", { expired: result.expired });
  return result;
}
