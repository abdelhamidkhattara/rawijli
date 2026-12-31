import "server-only";

import { and, count, desc, eq, ilike, inArray, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import {
  aiCreditTransactions,
  auditLogs,
  contracts,
  disputeEvents,
  disputes,
  freelancerProfiles,
  grants,
  subscriptions,
  transactions,
  users,
  workspaces,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertRole } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeAuditLog, serializeDispute, serializeUser } from "@/server/serializers";
import { fieldError, uuidParam } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import { invalidatePublicDirectoryCache } from "@/server/redis/cache";
import { loadFreelancerBundles } from "@/server/db/queries";
import { getPaymentProvider } from "@/server/payments/registry";
import { PLAN_MONTHLY_USD } from "./subscription.service";

const adminUserPatchSchema = z
  .object({
    status: z.enum(["active", "pending", "suspended"]).optional(),
    plan: z.enum(["starter", "growth", "scale"]).optional(),
    aiCreditsLimit: z.coerce.number().int().min(0).max(10_000_000).optional(),
    aiCreditsUsed: z.coerce.number().int().min(0).max(10_000_000).optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), "Provide at least one field");

export async function updateAdminUser(actor: SessionActor, idRaw: string, input: unknown) {
  assertRole(actor, ["admin"]);
  const data = adminUserPatchSchema.parse(input);
  const userId = uuidParam(idRaw, "User");
  const db = getDb();
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user) throw new AppError({ message: "User not found", status: 404, code: "NOT_FOUND" });

  if (userId === actor.id && data.status !== undefined && data.status !== "active") {
    throw new AppError({
      message: "You cannot suspend your own admin account.",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { status: ["You cannot suspend your own admin account."] },
    });
  }
  if (data.plan !== undefined && user.role !== "owner") {
    throw new AppError({
      message: "Only owner accounts have a subscription plan.",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { plan: ["Only owner accounts have a subscription plan."] },
    });
  }

  const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (data.status !== undefined) patch.status = data.status;
  if (data.plan !== undefined) patch.plan = data.plan;
  if (data.aiCreditsLimit !== undefined) patch.aiCreditsLimit = data.aiCreditsLimit;
  if (data.aiCreditsUsed !== undefined) patch.aiCreditsUsed = data.aiCreditsUsed;

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(users).set(patch).where(eq(users.id, user.id)).returning();

    if (data.plan !== undefined && user.role === "owner") {
      const owned = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, user.id));
      if (owned.length > 0) {
        const planPrice = PLAN_MONTHLY_USD[data.plan];
        await tx
          .update(subscriptions)
          .set({ plan: data.plan, amount: planPrice.toFixed(2), updatedAt: new Date() })
          .where(inArray(subscriptions.workspaceId, owned.map((w) => w.id)));
      }
    }

    const creditDelta = row.aiCreditsUsed - user.aiCreditsUsed;
    const limitDelta = row.aiCreditsLimit - user.aiCreditsLimit;
    if (creditDelta !== 0 || limitDelta !== 0) {
      await tx.insert(aiCreditTransactions).values({
        userId: user.id,
        workspaceId: user.workspaceId ?? row.workspaceId ?? null,
        actorId: actor.id,
        type: "adjustment",
        delta: creditDelta,
        limitDelta,
        usedAfter: row.aiCreditsUsed,
        limitAfter: row.aiCreditsLimit,
        reason: "admin.adjustment",
        metadata: {
          adminUserId: actor.id,
          before: { used: user.aiCreditsUsed, limit: user.aiCreditsLimit },
          after: { used: row.aiCreditsUsed, limit: row.aiCreditsLimit },
        },
      });
    }

    await recordAudit(tx, actor, {
      action: "admin.user_updated",
      entityType: "user",
      entityId: user.id,
      summary: `Admin updated user ${user.email}`,
      metadata: {
        before: {
          status: user.status,
          plan: user.plan,
          aiCreditsLimit: user.aiCreditsLimit,
          aiCreditsUsed: user.aiCreditsUsed,
        },
        after: data,
      },
    });
    return row;
  });

  await invalidatePublicDirectoryCache();
  return serializeUser(updated);
}

const disputeResolveSchema = z.object({
  decision: z.enum(["resolved", "escalated"]).optional().default("resolved"),
  resolution: z.string().trim().max(3000).nullable().optional(),
  escrow: z.enum(["none", "release", "refund"]).optional().default("none"),
});

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export async function resolveDispute(actor: SessionActor, idRaw: string, input: unknown) {
  assertRole(actor, ["admin"]);
  const data = disputeResolveSchema.parse(input ?? {});
  const id = uuidParam(idRaw, "Dispute");
  const db = getDb();

  const disputeRows = await db.select().from(disputes).where(eq(disputes.id, id)).limit(1);
  const dispute = disputeRows[0];
  if (!dispute) throw new AppError({ message: "Dispute not found", status: 404, code: "NOT_FOUND" });
  if (dispute.status === "resolved" || (data.decision === "escalated" && dispute.status === "escalated")) {
    throw new AppError({ message: `This dispute is already ${dispute.status}.`, status: 409, code: "CONFLICT" });
  }

  const contractRows = await db.select().from(contracts).where(eq(contracts.id, dispute.contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, contract.workspaceId)).limit(1);
  const workspace = wsRows[0];
  const resolutionText =
    (data.resolution && data.resolution.trim()) ||
    "Resolved from the admin workspace. Review escrow in the contract record before releasing funds.";

  const updated = await db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(disputes)
      .set({ status: data.decision, resolution: data.decision === "resolved" ? resolutionText : dispute.resolution, updatedAt: now })
      .where(eq(disputes.id, id))
      .returning();

    let nextContractStatus: string = contract.status;
    const paymentProvider = data.escrow !== "none" && data.decision === "resolved" ? getPaymentProvider() : null;
    if (data.decision === "resolved" && data.escrow !== "none" && paymentProvider) {
      const moneyRows = await tx
        .select({ type: transactions.type, amount: transactions.amount, providerReference: transactions.providerReference })
        .from(transactions)
        .where(and(eq(transactions.contractId, contract.id), inArray(transactions.type, ["escrow_hold", "escrow_release"])));
      const holdRows = moneyRows.filter((t) => t.type === "escrow_hold");
      const holdTotal = holdRows.reduce((s, t) => round2(s + Number(t.amount)), 0);
      const releasedTotal = moneyRows.filter((t) => t.type === "escrow_release").reduce((s, t) => round2(s + Number(t.amount)), 0);
      const remaining = Math.max(0, round2(holdTotal - releasedTotal));
      const holdProviderRef = holdRows[0]?.providerReference ?? `sandbox_hold_${contract.id}`;

      if (data.escrow === "release") {
        if (remaining > 0) {
          const released = paymentProvider.release(holdProviderRef, remaining);
          const ref = `${released.reference}_dispute_${id}`;
          await tx.insert(transactions).values({
            contractId: contract.id,
            workspaceId: contract.workspaceId,
            type: "escrow_release",
            status: "released",
            amount: remaining.toFixed(2),
            currency: workspace?.currency ?? "USD",
            providerReference: ref,
            metadata: {
              disputeId: id,
              reason: "dispute_resolution_release",
              providerReference: ref,
              paymentDriver: paymentProvider.driver,
              isSandbox: paymentProvider.driver === "sandbox",
            },
          });
        }
        if (holdTotal > 0) {
          await tx.update(transactions).set({ status: "released" }).where(and(eq(transactions.contractId, contract.id), eq(transactions.type, "escrow_hold")));
        }
        nextContractStatus = "completed";
        await tx.update(contracts).set({ status: "completed", updatedAt: now }).where(eq(contracts.id, contract.id));
      } else if (data.escrow === "refund") {
        if (remaining > 0) {
          const refunded = paymentProvider.refund(holdProviderRef, remaining);
          const ref = `${refunded.reference}_dispute_${id}`;
          await tx.insert(transactions).values({
            contractId: contract.id,
            workspaceId: contract.workspaceId,
            type: "refund",
            status: "refunded",
            amount: remaining.toFixed(2),
            currency: workspace?.currency ?? "USD",
            providerReference: ref,
            metadata: {
              disputeId: id,
              reason: "dispute_resolution_refund",
              providerReference: ref,
              paymentDriver: paymentProvider.driver,
              isSandbox: paymentProvider.driver === "sandbox",
            },
          });
        }
        nextContractStatus = "cancelled";
        await tx.update(contracts).set({ status: "cancelled", updatedAt: now }).where(eq(contracts.id, contract.id));
        await tx
          .update(grants)
          .set({ accessEnabled: false, updatedAt: now })
          .where(and(eq(grants.workspaceId, contract.workspaceId), eq(grants.freelancerId, contract.freelancerId)));
      }
    }

    // Legacy DisputeEvent timeline rows (DisputeController / Filament DisputeResource).
    const eventComment =
      data.decision === "resolved"
        ? `${resolutionText} (${data.escrow})`
        : (data.resolution && data.resolution.trim()) || "Escalated for platform review.";
    await tx.insert(disputeEvents).values({
      disputeId: id,
      actorId: actor.id,
      status: data.decision,
      comment: eventComment,
      createdAt: now,
    });

    await recordAudit(tx, actor, {
      action: data.decision === "resolved" ? "dispute.resolved" : "dispute.escalated",
      entityType: "dispute",
      entityId: id,
      workspaceId: contract.workspaceId,
      summary: `Dispute ${data.decision} on “${contract.title}”`,
      metadata: { contractId: contract.id, from: dispute.status, to: data.decision, escrow: data.escrow, resolution: resolutionText, contractStatusAfter: nextContractStatus },
    });
    return row;
  });

  const flRows = await db
    .select({ userId: freelancerProfiles.userId })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.id, contract.freelancerId))
    .limit(1);
  const title = data.decision === "resolved" ? "Dispute resolved" : "Dispute escalated";
  const body = `Rawijli admin marked the dispute on “${contract.title}” as ${data.decision}.`;
  if (workspace?.ownerId) {
    await notifyUsers(db, [workspace.ownerId], { title, body, href: "/app/contracts" });
  }
  await notifyUsers(db, [flRows[0]?.userId], { title, body, href: "/pro/contracts" });

  return serializeDispute(updated);
}

export async function listAdminFreelancers(actor: SessionActor, searchParams: URLSearchParams) {
  assertRole(actor, ["admin"]);
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();
  const conditions: SQL[] = [];
  const vetting = (searchParams.get("vetting") ?? "").trim();
  if (vetting && vetting !== "all") {
    if (!["approved", "pending", "rejected"].includes(vetting)) throw fieldError("vetting", "Expected approved, pending, or rejected");
    conditions.push(eq(freelancerProfiles.vetting, vetting as "approved" | "pending" | "rejected"));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(freelancerProfiles.name, `%${q}%`));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(freelancerProfiles).where(where),
    db
      .select({ id: freelancerProfiles.id })
      .from(freelancerProfiles)
      .where(where)
      .orderBy(desc(freelancerProfiles.createdAt))
      .limit(perPage)
      .offset(offset),
  ]);
  const bundles = await loadFreelancerBundles(db, rows.map((r) => r.id));
  const byId = new Map(bundles.map((b) => [b.id, b]));
  return {
    items: rows.map((r) => byId.get(r.id)).filter((b): b is NonNullable<typeof b> => Boolean(b)),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function listAuditLogs(actor: SessionActor, searchParams: URLSearchParams) {
  assertRole(actor, ["admin"]);
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 25, maxPerPage: 100 });
  const db = getDb();
  const conditions: SQL[] = [];

  const action = (searchParams.get("action") ?? "").trim();
  if (action) {
    if (action.endsWith("*")) conditions.push(ilike(auditLogs.action, `${action.slice(0, -1)}%`));
    else conditions.push(eq(auditLogs.action, action));
  }
  const entityType = (searchParams.get("entityType") ?? "").trim();
  if (entityType) conditions.push(eq(auditLogs.entityType, entityType));
  const entityId = (searchParams.get("entityId") ?? "").trim();
  if (entityId) conditions.push(eq(auditLogs.entityId, uuidParam(entityId, "Entity")));
  const actorId = (searchParams.get("actorId") ?? "").trim();
  if (actorId) conditions.push(eq(auditLogs.actorId, uuidParam(actorId, "Actor")));
  const workspaceId = (searchParams.get("workspaceId") ?? "").trim();
  if (workspaceId) conditions.push(eq(auditLogs.workspaceId, uuidParam(workspaceId, "Workspace")));
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(auditLogs.summary, `%${q}%`));

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(auditLogs).where(where),
    db.select().from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeAuditLog),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}
