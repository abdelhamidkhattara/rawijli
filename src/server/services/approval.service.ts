import "server-only";

import { and, count, desc, eq, ilike, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import {
  approvals,
  calendarItems,
  campaigns,
  freelancerProfiles,
  grants,
  workspaces,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspaceOwner, forbidden, resolveWorkspaceId } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeApproval } from "@/server/serializers";
import { uuidParam } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import { applyApprovedCampaignEdit } from "./campaign.service";

const decisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
});

const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
const APPROVAL_TYPES = ["new_campaign", "campaign_edit", "budget_change", "schedule_post"] as const;

export async function listApprovals(actor: SessionActor, searchParams: URLSearchParams) {
  if (actor.role !== "owner") throw forbidden("Only workspace owners can view approvals");
  const workspaceId = await resolveWorkspaceId(actor, searchParams.get("workspaceId"));
  await assertWorkspaceOwner(actor, workspaceId);

  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const conditions: SQL[] = [eq(approvals.workspaceId, workspaceId)];
  const status = searchParams.get("status");
  if (status) {
    if (!(APPROVAL_STATUSES as readonly string[]).includes(status)) throw new AppError({ message: "Unknown approval status", status: 422, code: "VALIDATION_ERROR", errors: { status: ["Unknown approval status"] } });
    conditions.push(eq(approvals.status, status as (typeof APPROVAL_STATUSES)[number]));
  }
  const type = searchParams.get("type");
  if (type) {
    if (!(APPROVAL_TYPES as readonly string[]).includes(type)) throw new AppError({ message: "Unknown approval type", status: 422, code: "VALIDATION_ERROR", errors: { type: ["Unknown approval type"] } });
    conditions.push(eq(approvals.type, type as (typeof APPROVAL_TYPES)[number]));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(approvals.title, `%${q}%`));

  const where = and(...conditions);
  const db = getDb();
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(approvals).where(where),
    db.select().from(approvals).where(where).orderBy(desc(approvals.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeApproval),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

function payloadString(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function payloadNumber(payload: Record<string, unknown>, key: string) {
  const value = Number(payload[key]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export async function decideApproval(actor: SessionActor, idRaw: string, input: unknown) {
  const { decision } = decisionSchema.parse(input);
  const id = uuidParam(idRaw, "Approval");
  const db = getDb();

  const existingRows = await db.select().from(approvals).where(eq(approvals.id, id)).limit(1);
  const existing = existingRows[0];
  if (!existing) throw new AppError({ message: "Approval not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspaceOwner(actor, existing.workspaceId);

  const result = await db.transaction(async (tx) => {
    // Row lock makes the decision apply-once even under concurrent requests.
    const lockedRows = await tx.select().from(approvals).where(eq(approvals.id, id)).for("update");
    const approval = lockedRows[0];
    if (!approval) throw new AppError({ message: "Approval not found", status: 404, code: "NOT_FOUND" });
    if (approval.status !== "pending") {
      throw new AppError({
        message: `This approval was already ${approval.status}.`,
        status: 409,
        code: "CONFLICT",
      });
    }

    // Legacy ApprovalService::decide — an approval from a freelancer whose workspace access has since
    // been revoked cannot be approved (stale grant guard). Rejection is always allowed.
    if (decision === "approved" && approval.freelancerId) {
      const grantRows = await tx
        .select({ accessEnabled: grants.accessEnabled })
        .from(grants)
        .where(and(eq(grants.workspaceId, approval.workspaceId), eq(grants.freelancerId, approval.freelancerId)))
        .limit(1);
      if (!grantRows[0] || !grantRows[0].accessEnabled) {
        throw new AppError({
          message: "Access or the underlying contract is no longer active. Reject this stale request.",
          status: 409,
          code: "CONFLICT",
        });
      }
    }

    const payload = (approval.payload ?? {}) as Record<string, unknown>;
    const now = new Date();

    if (approval.type === "budget_change") {
      const campaignId = payloadString(payload, "campaignId");
      const to = payloadNumber(payload, "to") ?? Number(approval.afterPayload?.dailyBudget);
      if (!campaignId || !Number.isFinite(to) || to <= 0) throw new AppError({ message: "Approval payload is incomplete", status: 409, code: "CONFLICT" });
      const campaignRows = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
      const campaign = campaignRows[0];
      if (!campaign || campaign.workspaceId !== approval.workspaceId) {
        throw new AppError({ message: "The linked campaign no longer exists", status: 409, code: "CONFLICT" });
      }
      if (decision === "approved") {
        const from = payload.from !== undefined && payload.from !== null ? Number(payload.from) : Number(approval.beforePayload?.dailyBudget);
        if (Number.isFinite(from) && Number(campaign.dailyBudget) !== from) {
          throw new AppError({
            message: "Campaign budget changed after this request. Reject and request a new review.",
            status: 409,
            code: "CONFLICT",
          });
        }
        await tx
          .update(campaigns)
          .set({ dailyBudget: String(to), updatedAt: now })
          .where(eq(campaigns.id, campaign.id));
      }
    } else if (approval.type === "new_campaign" || approval.type === "campaign_edit") {
      const campaignId = payloadString(payload, "campaignId");
      if (!campaignId) throw new AppError({ message: "Approval payload is incomplete", status: 409, code: "CONFLICT" });
      const campaignRows = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
      const campaign = campaignRows[0];
      if (!campaign || campaign.workspaceId !== approval.workspaceId) {
        throw new AppError({ message: "The linked campaign no longer exists", status: 409, code: "CONFLICT" });
      }
      if (decision === "approved") {
        if (approval.type === "new_campaign" && campaign.status !== "pending_approval") {
          throw new AppError({ message: "Campaign state changed before approval.", status: 409, code: "CONFLICT" });
        }
        await applyApprovedCampaignEdit(tx, campaign, approval.afterPayload ?? null);
      } else if (approval.type === "new_campaign") {
        // Only revert campaigns still awaiting approval — never clobber a campaign activated meanwhile.
        await tx
          .update(campaigns)
          .set({ status: "draft", updatedAt: now })
          .where(and(eq(campaigns.id, campaign.id), eq(campaigns.status, "pending_approval")));
      }
    } else if (approval.type === "schedule_post") {
      const itemId = payloadString(payload, "itemId");
      if (!itemId) throw new AppError({ message: "Approval payload is incomplete", status: 409, code: "CONFLICT" });
      const itemRows = await tx.select().from(calendarItems).where(eq(calendarItems.id, itemId)).limit(1);
      const item = itemRows[0];
      if (!item || item.workspaceId !== approval.workspaceId) {
        throw new AppError({ message: "The linked calendar item no longer exists", status: 409, code: "CONFLICT" });
      }
      if (decision === "approved") {
        const after = (approval.afterPayload ?? {}) as Record<string, unknown>;
        const patch: Partial<typeof calendarItems.$inferInsert> = {
          status: "scheduled",
          lastError: null,
          updatedAt: now,
        };
        if (typeof after.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(after.date)) patch.date = after.date;
        if (typeof after.time === "string" && /^\d{1,2}:\d{2}/.test(after.time)) patch.time = after.time;
        if (after.channel === "instagram" || after.channel === "facebook" || after.channel === "tiktok") patch.channel = after.channel;
        if (after.kind === "organic" || after.kind === "ad") patch.kind = after.kind;
        if (typeof after.title === "string" && after.title.trim()) patch.title = after.title.trim();
        if (after.caption !== undefined) patch.caption = typeof after.caption === "string" ? after.caption : null;
        if (after.creativeId !== undefined) patch.creativeId = typeof after.creativeId === "string" ? after.creativeId : null;
        await tx.update(calendarItems).set(patch).where(eq(calendarItems.id, item.id));
      } else {
        await tx
          .update(calendarItems)
          .set({ status: "draft", updatedAt: now })
          .where(and(eq(calendarItems.id, item.id), eq(calendarItems.status, "pending_approval")));
      }
    }

    const [updated] = await tx
      .update(approvals)
      .set({ status: decision, decidedById: actor.id, decidedAt: now, updatedAt: now })
      .where(eq(approvals.id, approval.id))
      .returning();

    const recipientUserIds: string[] = [];
    if (approval.freelancerId) {
      const flRows = await tx
        .select({ userId: freelancerProfiles.userId })
        .from(freelancerProfiles)
        .where(eq(freelancerProfiles.id, approval.freelancerId))
        .limit(1);
      if (flRows[0]) recipientUserIds.push(flRows[0].userId);
    }
    if (recipientUserIds.length) {
      await notifyUsers(tx, recipientUserIds, {
        title: decision === "approved" ? "Request approved" : "Request rejected",
        body: `${approval.title} was ${decision} by the workspace owner.`,
        href: "/pro",
      });
    }

    const wsRows = await tx.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, approval.workspaceId)).limit(1);
    if (wsRows[0]) {
      await notifyUsers(tx, [wsRows[0].ownerId], {
        title: decision === "approved" ? "Request approved" : "Request rejected",
        body: approval.title,
        href: "/app/approvals",
      });
    }

    await recordAudit(tx, actor, {
      action: decision === "approved" ? "approval.approved" : "approval.rejected",
      entityType: "approval",
      entityId: approval.id,
      workspaceId: approval.workspaceId,
      summary: approval.title,
      metadata: { before: { status: "pending" }, after: { status: decision }, type: approval.type },
    });

    return updated;
  });

  return serializeApproval(result);
}
