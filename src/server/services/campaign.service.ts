import "server-only";

import { and, count, desc, eq, ilike, inArray, ne, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import type { Db } from "@/server/db/drizzle";
import { adSets, ads, approvals, campaigns, connections, creatives, workspaces } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import {
  assertWorkspaceOwner,
  assertWorkspacePermission,
  resolveWorkspaceId,
} from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeAd, serializeAdSet, serializeApproval, serializeCampaign } from "@/server/serializers";
import { dateOnlySchema, fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import type { CampaignStatus, Platform } from "@/shared/types/domain";

export type TxHandle = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | TxHandle;

const PLATFORMS = ["meta", "tiktok"] as const;
const CAMPAIGN_STATUSES = ["active", "paused", "draft", "pending_approval", "archived"] as const;
const CHILD_STATUSES = ["draft", "active", "paused", "archived"] as const;
const AD_FORMATS = ["image", "video", "carousel", "text"] as const;

const urlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || /^https?:\/\//i.test(v), "Must be an http(s) URL");

const adInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  format: z.enum(AD_FORMATS).default("image"),
  headline: z.string().trim().max(200).nullable().optional(),
  primaryText: z.string().trim().max(2000).nullable().optional(),
  destinationUrl: urlSchema.nullable().optional(),
  creativeId: uuidSchema.nullable().optional(),
});

const adSetInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  targeting: z.string().trim().max(500).nullable().optional(),
  dailyBudget: z.number().min(0).max(10_000_000).optional(),
  ads: z.array(adInputSchema).max(25).optional(),
});

type AdSetInput = z.infer<typeof adSetInputSchema>;

const campaignCreateSchema = z
  .object({
    workspaceId: uuidSchema,
    name: z.string().trim().min(1).max(160),
    platform: z.enum(PLATFORMS),
    objective: z.string().trim().min(1).max(80),
    dailyBudget: z.number().positive().max(10_000_000),
    lifetimeBudget: z.number().positive().max(100_000_000).nullable().optional(),
    startsAt: dateOnlySchema.nullable().optional(),
    endsAt: dateOnlySchema.nullable().optional(),
    connectionId: uuidSchema.nullable().optional(),
    publish: z.boolean().optional(),
    adSets: z.array(adSetInputSchema).max(10).optional(),
  })
  .refine((v) => !(v.startsAt && v.endsAt) || v.endsAt >= v.startsAt, {
    message: "End date must be on or after the start date",
    path: ["endsAt"],
  });

const campaignUpdateSchema = z
  .object({
    workspaceId: uuidSchema.optional(),
    name: z.string().trim().min(1).max(160).optional(),
    platform: z.enum(PLATFORMS).optional(),
    objective: z.string().trim().min(1).max(80).optional(),
    dailyBudget: z.number().positive().max(10_000_000).optional(),
    lifetimeBudget: z.number().positive().max(100_000_000).nullable().optional(),
    startsAt: dateOnlySchema.nullable().optional(),
    endsAt: dateOnlySchema.nullable().optional(),
    connectionId: uuidSchema.nullable().optional(),
    publish: z.boolean().optional(),
    adSets: z.array(adSetInputSchema).max(10).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

const campaignStatusSchema = z.object({
  status: z.enum(["active", "paused", "archived"]),
});

const budgetSchema = z.object({
  dailyBudget: z.number().positive().max(10_000_000),
  reason: z.string().trim().max(2000).optional(),
});

const adSetCreateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  targeting: z.string().trim().max(500).nullable().optional(),
  dailyBudget: z.number().min(0).max(10_000_000).optional(),
  status: z.enum(CHILD_STATUSES).optional(),
});

const adSetPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    targeting: z.string().trim().max(500).nullable().optional(),
    dailyBudget: z.number().min(0).max(10_000_000).optional(),
    status: z.enum(CHILD_STATUSES).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

const adPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    format: z.enum(AD_FORMATS).optional(),
    headline: z.string().trim().max(200).nullable().optional(),
    primaryText: z.string().trim().max(2000).nullable().optional(),
    destinationUrl: urlSchema.nullable().optional(),
    creativeId: uuidSchema.nullable().optional(),
    status: z.enum(CHILD_STATUSES).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

function childStatusFor(status: CampaignStatus): "active" | "paused" | "draft" {
  if (status === "active") return "active";
  if (status === "paused") return "paused";
  return "draft";
}

function defaultAdSetsFor(name: string, dailyBudget: number): AdSetInput[] {
  return [
    {
      name: `${name} · prospecting`,
      targeting: null,
      dailyBudget,
      ads: [
        {
          name: `${name} · primary`,
          format: "image",
          headline: name,
          primaryText: `Draft creative for ${name}. Replace with an approved creative before publishing.`,
          destinationUrl: null,
          creativeId: null,
        },
      ],
    },
  ];
}

async function validateConnectionAndCreatives(
  dbOrTx: DbOrTx,
  opts: {
    workspaceId: string;
    platform: string;
    connectionId?: string | null;
    publish?: boolean;
    creativeIds?: Array<string | null | undefined>;
  },
) {
  if (opts.connectionId) {
    const conn = await dbOrTx.select().from(connections).where(eq(connections.id, opts.connectionId)).limit(1);
    if (!conn[0] || conn[0].workspaceId !== opts.workspaceId) {
      throw fieldError("connectionId", "Connection does not belong to this workspace");
    }
    if (conn[0].platform !== opts.platform) {
      throw fieldError("connectionId", "Connection platform does not match the campaign platform");
    }
    if (opts.publish && conn[0].status !== "connected") {
      throw new AppError({
        message: "Reconnect the selected account before publishing.",
        status: 422,
        code: "VALIDATION_ERROR",
        errors: { connectionId: ["Reconnect the selected account before publishing."] },
      });
    }
  }

  const creativeIds = Array.from(new Set((opts.creativeIds ?? []).filter((v): v is string => typeof v === "string" && v.length > 0)));
  if (creativeIds.length > 0) {
    const rows = await dbOrTx
      .select({ id: creatives.id, workspaceId: creatives.workspaceId })
      .from(creatives)
      .where(inArray(creatives.id, creativeIds));
    const validCount = rows.filter((r) => r.workspaceId === opts.workspaceId).length;
    if (validCount !== creativeIds.length) {
      throw new AppError({
        message: "A selected creative is not available in this workspace.",
        status: 422,
        code: "VALIDATION_ERROR",
        errors: { creativeId: ["A selected creative is not available in this workspace."] },
      });
    }
  }
}

function creativeIdsFromAdSets(sets: AdSetInput[] | undefined): Array<string | null | undefined> {
  if (!sets) return [];
  return sets.flatMap((s) => (s.ads ?? []).map((a) => a.creativeId));
}

async function insertHierarchy(
  tx: TxHandle,
  campaignId: string,
  fallbackDailyBudget: number,
  sets: AdSetInput[],
  status: CampaignStatus,
) {
  const childStatus = childStatusFor(status);
  for (const setInput of sets) {
    const [adSet] = await tx
      .insert(adSets)
      .values({
        campaignId,
        name: setInput.name,
        targeting: setInput.targeting ?? null,
        dailyBudget: String(setInput.dailyBudget ?? fallbackDailyBudget),
        status: childStatus,
      })
      .returning();
    for (const adInput of setInput.ads ?? []) {
      await tx.insert(ads).values({
        adSetId: adSet.id,
        creativeId: adInput.creativeId ?? null,
        name: adInput.name,
        format: adInput.format,
        headline: adInput.headline ?? null,
        primaryText: adInput.primaryText ?? null,
        destinationUrl: adInput.destinationUrl || null,
        status: childStatus,
      });
    }
  }
}

async function replaceHierarchy(
  tx: TxHandle,
  campaignId: string,
  fallbackDailyBudget: number,
  sets: AdSetInput[],
  status: CampaignStatus,
) {
  const existingSets = await tx.select({ id: adSets.id }).from(adSets).where(eq(adSets.campaignId, campaignId));
  const ids = existingSets.map((s) => s.id);
  if (ids.length) await tx.delete(ads).where(inArray(ads.adSetId, ids));
  await tx.delete(adSets).where(eq(adSets.campaignId, campaignId));
  await insertHierarchy(tx, campaignId, fallbackDailyBudget, sets, status);
}

export async function loadCampaign(executor: DbOrTx, idRaw: string) {
  const id = uuidParam(idRaw, "Campaign");
  const rows = await executor.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (!rows[0]) throw new AppError({ message: "Campaign not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function loadCampaignHierarchy(executor: DbOrTx, campaignId: string) {
  const setRows = await executor.select().from(adSets).where(eq(adSets.campaignId, campaignId)).orderBy(adSets.createdAt);
  const setIds = setRows.map((s) => s.id);
  const adRows = setIds.length
    ? await executor.select().from(ads).where(inArray(ads.adSetId, setIds)).orderBy(ads.createdAt)
    : [];
  return setRows.map((s) => ({
    ...serializeAdSet(s),
    ads: adRows.filter((a) => a.adSetId === s.id).map(serializeAd),
  }));
}

/**
 * Legacy CampaignService::applyApprovedEdit — applies an approved campaign payload and activates the campaign
 * (including child ad sets and ads). Used for both `new_campaign` and `campaign_edit` approval decisions.
 */
export async function applyApprovedCampaignEdit(
  tx: TxHandle,
  campaign: typeof campaigns.$inferSelect,
  afterPayload: Record<string, unknown> | null,
) {
  const now = new Date();
  if (afterPayload && typeof afterPayload === "object") {
    const nextName = typeof afterPayload.name === "string" && afterPayload.name.trim() ? afterPayload.name.trim() : campaign.name;
    const nextObjective =
      typeof afterPayload.objective === "string" && afterPayload.objective.trim() ? afterPayload.objective.trim() : campaign.objective;
    const nextPlatform =
      afterPayload.platform === "meta" || afterPayload.platform === "tiktok" ? afterPayload.platform : campaign.platform;
    const nextBudget = Number(afterPayload.dailyBudget);
    const nextDailyBudget = Number.isFinite(nextBudget) && nextBudget > 0 ? nextBudget : Number(campaign.dailyBudget);
    const nextConnectionId = afterPayload.connectionId !== undefined ? (afterPayload.connectionId as string | null) : campaign.connectionId;
    const nextLifetime =
      afterPayload.lifetimeBudget !== undefined
        ? afterPayload.lifetimeBudget !== null && Number(afterPayload.lifetimeBudget) > 0
          ? String(afterPayload.lifetimeBudget)
          : null
        : campaign.lifetimeBudget;
    const nextStarts = afterPayload.startsAt !== undefined ? (afterPayload.startsAt as string | null) : campaign.startsAt;
    const nextEnds = afterPayload.endsAt !== undefined ? (afterPayload.endsAt as string | null) : campaign.endsAt;

    const parsedSets = Array.isArray(afterPayload.adSets)
      ? z.array(adSetInputSchema).max(10).parse(afterPayload.adSets)
      : undefined;

    await validateConnectionAndCreatives(tx, {
      workspaceId: campaign.workspaceId,
      platform: nextPlatform,
      connectionId: nextConnectionId,
      publish: false,
      creativeIds: parsedSets ? creativeIdsFromAdSets(parsedSets) : [],
    });

    const [updated] = await tx
      .update(campaigns)
      .set({
        name: nextName,
        objective: nextObjective,
        platform: nextPlatform,
        dailyBudget: String(nextDailyBudget),
        connectionId: nextConnectionId ?? null,
        lifetimeBudget: nextLifetime,
        startsAt: nextStarts,
        endsAt: nextEnds,
        status: "active",
        updatedAt: now,
      })
      .where(eq(campaigns.id, campaign.id))
      .returning();

    if (parsedSets && parsedSets.length > 0) {
      await replaceHierarchy(tx, campaign.id, nextDailyBudget, parsedSets, "active");
    } else {
      await tx.update(adSets).set({ status: "active", updatedAt: now }).where(and(eq(adSets.campaignId, campaign.id), ne(adSets.status, "archived")));
      const sets = await tx.select({ id: adSets.id }).from(adSets).where(eq(adSets.campaignId, campaign.id));
      const ids = sets.map((s) => s.id);
      if (ids.length) await tx.update(ads).set({ status: "active", updatedAt: now }).where(inArray(ads.adSetId, ids));
    }
    return updated;
  }

  // Fallback for legacy rows without after_payload: activate the campaign and its existing hierarchy.
  const [updated] = await tx
    .update(campaigns)
    .set({ status: "active", updatedAt: now })
    .where(eq(campaigns.id, campaign.id))
    .returning();
  await tx.update(adSets).set({ status: "active", updatedAt: now }).where(and(eq(adSets.campaignId, campaign.id), ne(adSets.status, "archived")));
  const sets = await tx.select({ id: adSets.id }).from(adSets).where(eq(adSets.campaignId, campaign.id));
  const ids = sets.map((s) => s.id);
  if (ids.length) await tx.update(ads).set({ status: "active", updatedAt: now }).where(inArray(ads.adSetId, ids));
  return updated;
}

export async function listCampaigns(actor: SessionActor, searchParams: URLSearchParams) {
  const workspaceId = await resolveWorkspaceId(actor, searchParams.get("workspaceId"));
  await assertWorkspacePermission(actor, workspaceId, "view_analytics");

  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 10, maxPerPage: 50 });
  const conditions: SQL[] = [eq(campaigns.workspaceId, workspaceId)];

  const platform = searchParams.get("platform");
  if (platform) {
    if (!(PLATFORMS as readonly string[]).includes(platform)) throw fieldError("platform", "Expected meta or tiktok");
    conditions.push(eq(campaigns.platform, platform as Platform));
  }
  const status = searchParams.get("status");
  if (status) {
    if (!(CAMPAIGN_STATUSES as readonly string[]).includes(status)) throw fieldError("status", "Unknown campaign status");
    conditions.push(eq(campaigns.status, status as CampaignStatus));
  }
  const objective = (searchParams.get("objective") ?? "").trim();
  if (objective) conditions.push(ilike(campaigns.objective, objective));
  const connectionId = (searchParams.get("connectionId") ?? "").trim();
  if (connectionId) {
    if (!uuidSchema.safeParse(connectionId).success) throw fieldError("connectionId", "Invalid identifier");
    conditions.push(eq(campaigns.connectionId, connectionId));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(campaigns.name, `%${q}%`));

  const where = and(...conditions);
  const db = getDb();
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(campaigns).where(where),
    db.select().from(campaigns).where(where).orderBy(desc(campaigns.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeCampaign),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function createCampaign(actor: SessionActor, input: unknown) {
  const data = campaignCreateSchema.parse(input);
  await assertWorkspacePermission(actor, data.workspaceId, "draft_campaigns");

  const db = getDb();
  const adSetInputs = data.adSets && data.adSets.length > 0 ? data.adSets : defaultAdSetsFor(data.name, data.dailyBudget);
  await validateConnectionAndCreatives(db, {
    workspaceId: data.workspaceId,
    platform: data.platform,
    connectionId: data.connectionId ?? null,
    publish: data.publish ?? false,
    creativeIds: creativeIdsFromAdSets(adSetInputs),
  });

  const isFreelancer = actor.role !== "owner";
  const status: CampaignStatus = isFreelancer ? "pending_approval" : data.publish === false ? "draft" : "active";

  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, data.workspaceId)).limit(1);
  const workspace = wsRows[0];
  if (!workspace) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const afterPayload = {
    workspaceId: data.workspaceId,
    connectionId: data.connectionId ?? null,
    name: data.name,
    platform: data.platform,
    objective: data.objective,
    dailyBudget: data.dailyBudget,
    lifetimeBudget: data.lifetimeBudget ?? null,
    startsAt: data.startsAt ?? null,
    endsAt: data.endsAt ?? null,
    publish: data.publish ?? false,
    adSets: adSetInputs,
  };

  const result = await db.transaction(async (tx) => {
    const [campaign] = await tx
      .insert(campaigns)
      .values({
        workspaceId: data.workspaceId,
        connectionId: data.connectionId ?? null,
        platform: data.platform,
        name: data.name,
        objective: data.objective,
        status,
        dailyBudget: String(data.dailyBudget),
        lifetimeBudget: data.lifetimeBudget != null ? String(data.lifetimeBudget) : null,
        startsAt: data.startsAt ?? null,
        endsAt: data.endsAt ?? null,
        createdBy: isFreelancer ? "freelancer" : "owner",
        createdById: actor.id,
      })
      .returning();

    await insertHierarchy(tx, campaign.id, data.dailyBudget, adSetInputs, status);

    let approval = null;
    if (isFreelancer) {
      const [created] = await tx
        .insert(approvals)
        .values({
          workspaceId: data.workspaceId,
          freelancerId: actor.freelancerProfileId,
          createdById: actor.id,
          type: "new_campaign",
          title: `New campaign: ${data.name}`,
          summary: `${data.platform} · $${data.dailyBudget}/day · ${data.objective}`,
          afterPayload,
          payload: { campaignId: campaign.id },
          status: "pending",
        })
        .returning();
      approval = created;
      await notifyUsers(tx, [workspace.ownerId], {
        title: "New campaign needs approval",
        body: `${actor.name} drafted “${data.name}”.`,
        href: "/app/approvals",
      });
    }
    await recordAudit(tx, actor, {
      action: "campaign.created",
      entityType: "campaign",
      entityId: campaign.id,
      workspaceId: campaign.workspaceId,
      summary: campaign.name,
      metadata: { status, platform: campaign.platform },
    });
    return { campaign, approval };
  });

  return {
    campaign: serializeCampaign(result.campaign),
    approval: result.approval ? serializeApproval(result.approval) : null,
  };
}

export async function updateCampaign(actor: SessionActor, idRaw: string, input: unknown) {
  const data = campaignUpdateSchema.parse(input);
  const db = getDb();
  const campaign = await loadCampaign(db, idRaw);

  await assertWorkspacePermission(actor, campaign.workspaceId, "draft_campaigns");
  if (data.workspaceId !== undefined && data.workspaceId !== campaign.workspaceId) {
    throw new AppError({
      message: "A campaign cannot be moved between workspaces.",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { workspaceId: ["A campaign cannot be moved between workspaces."] },
    });
  }

  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, campaign.workspaceId)).limit(1);
  const workspace = wsRows[0];
  if (!workspace) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const effective = {
    workspaceId: campaign.workspaceId,
    connectionId: data.connectionId !== undefined ? data.connectionId : campaign.connectionId,
    name: data.name ?? campaign.name,
    platform: (data.platform ?? campaign.platform) as "meta" | "tiktok",
    objective: data.objective ?? campaign.objective,
    dailyBudget: data.dailyBudget ?? Number(campaign.dailyBudget),
    lifetimeBudget: data.lifetimeBudget !== undefined ? data.lifetimeBudget : campaign.lifetimeBudget !== null ? Number(campaign.lifetimeBudget) : null,
    startsAt: data.startsAt !== undefined ? data.startsAt : campaign.startsAt,
    endsAt: data.endsAt !== undefined ? data.endsAt : campaign.endsAt,
    publish: data.publish ?? false,
  };
  if (effective.startsAt && effective.endsAt && effective.endsAt < effective.startsAt) {
    throw fieldError("endsAt", "End date must be on or after the start date");
  }

  const existingHierarchy = await loadCampaignHierarchy(db, campaign.id);
  const afterPayload = {
    ...effective,
    adSets:
      data.adSets ??
      existingHierarchy.map((s) => ({
        name: s.name,
        targeting: s.targeting,
        dailyBudget: s.dailyBudget,
        ads: s.ads.map((a) => ({
          name: a.name,
          format: a.format as (typeof AD_FORMATS)[number],
          headline: a.headline,
          primaryText: a.primaryText,
          destinationUrl: a.destinationUrl,
          creativeId: a.creativeId ?? null,
        })),
      })),
  };
  const parsedSets = afterPayload.adSets as AdSetInput[];

  await validateConnectionAndCreatives(db, {
    workspaceId: campaign.workspaceId,
    platform: effective.platform,
    connectionId: effective.connectionId,
    publish: effective.publish,
    creativeIds: creativeIdsFromAdSets(parsedSets),
  });

  if (actor.role === "freelancer") {
    await db.transaction(async (tx) => {
      const beforeSnapshot = { ...serializeCampaign(campaign), adSets: existingHierarchy };
      await tx.insert(approvals).values({
        workspaceId: campaign.workspaceId,
        freelancerId: actor.freelancerProfileId,
        createdById: actor.id,
        type: "campaign_edit",
        title: `Edit ${campaign.name}`,
        summary: `${actor.name} requested a full campaign edit.`,
        beforePayload: beforeSnapshot,
        afterPayload,
        payload: { campaignId: campaign.id },
        status: "pending",
      });
      await notifyUsers(tx, [workspace.ownerId], {
        title: "Campaign edit approval needed",
        body: `${actor.name} requested changes to ${campaign.name}`,
        href: "/app/approvals",
      });
      await recordAudit(tx, actor, {
        action: "campaign.edit_requested",
        entityType: "campaign",
        entityId: campaign.id,
        workspaceId: campaign.workspaceId,
        summary: campaign.name,
      });
    });
    // Legacy CampaignService::update — freelancer edit returns the unchanged campaign until approved.
    return serializeCampaign(campaign);
  }

  const updated = await db.transaction(async (tx) => {
    const nextStatus: CampaignStatus =
      data.publish === true && campaign.status === "draft" ? "active" : campaign.status;
    const [row] = await tx
      .update(campaigns)
      .set({
        connectionId: effective.connectionId ?? null,
        name: effective.name,
        platform: effective.platform,
        objective: effective.objective,
        dailyBudget: String(effective.dailyBudget),
        lifetimeBudget: effective.lifetimeBudget !== null && effective.lifetimeBudget !== undefined ? String(effective.lifetimeBudget) : null,
        startsAt: effective.startsAt ?? null,
        endsAt: effective.endsAt ?? null,
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, campaign.id))
      .returning();
    if (data.adSets !== undefined) {
      await replaceHierarchy(tx, campaign.id, effective.dailyBudget, data.adSets, nextStatus);
    } else if (nextStatus !== campaign.status) {
      await tx.update(adSets).set({ status: childStatusFor(nextStatus), updatedAt: new Date() }).where(and(eq(adSets.campaignId, campaign.id), ne(adSets.status, "archived")));
    }
    await recordAudit(tx, actor, {
      action: "campaign.updated",
      entityType: "campaign",
      entityId: campaign.id,
      workspaceId: campaign.workspaceId,
      summary: row.name,
      metadata: {
        before: { status: campaign.status, dailyBudget: Number(campaign.dailyBudget) },
        after: { status: row.status, dailyBudget: Number(row.dailyBudget) },
      },
    });
    return row;
  });
  return serializeCampaign(updated);
}

export async function duplicateCampaign(actor: SessionActor, idRaw: string) {
  const db = getDb();
  const campaign = await loadCampaign(db, idRaw);
  await assertWorkspacePermission(actor, campaign.workspaceId, "draft_campaigns");

  const hierarchy = await loadCampaignHierarchy(db, campaign.id);
  const input = {
    workspaceId: campaign.workspaceId,
    connectionId: campaign.connectionId,
    name: `${campaign.name} (Copy)`.slice(0, 160),
    platform: campaign.platform,
    objective: campaign.objective,
    dailyBudget: Number(campaign.dailyBudget),
    lifetimeBudget: campaign.lifetimeBudget !== null ? Number(campaign.lifetimeBudget) : null,
    startsAt: campaign.startsAt,
    endsAt: campaign.endsAt,
    publish: false,
    ...(hierarchy.length
      ? {
          adSets: hierarchy.map((s) => ({
            name: s.name,
            targeting: s.targeting,
            dailyBudget: s.dailyBudget,
            ads: s.ads.map((a) => ({
              name: a.name,
              format: (AD_FORMATS as readonly string[]).includes(a.format) ? a.format : "image",
              headline: a.headline,
              primaryText: a.primaryText,
              destinationUrl: a.destinationUrl,
              creativeId: a.creativeId ?? null,
            })),
          })),
        }
      : {}),
  };
  const created = await createCampaign(actor, input);
  return { campaign: created.campaign, approval: created.approval };
}

export async function updateCampaignStatus(actor: SessionActor, idRaw: string, input: unknown) {
  const { status } = campaignStatusSchema.parse(input);
  const db = getDb();
  const campaign = await loadCampaign(db, idRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);

  if (campaign.status === "pending_approval") {
    throw new AppError({
      message: "This campaign is waiting for owner approval before it can be activated.",
      status: 409,
      code: "CONFLICT",
    });
  }
  if (campaign.status === "draft" && status === "active") {
    throw new AppError({
      message: "Only active or paused campaigns can be toggled. Publish the draft first.",
      status: 409,
      code: "CONFLICT",
    });
  }

  if (status === "active") {
    const setCount = await db.select({ value: count() }).from(adSets).where(eq(adSets.campaignId, campaign.id));
    if (Number(setCount[0]?.value ?? 0) === 0) {
      throw new AppError({
        message: "Add at least one ad set before publishing.",
        status: 422,
        code: "VALIDATION_ERROR",
      });
    }
  }

  const updated = await db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(campaigns)
      .set({ status, updatedAt: now })
      .where(eq(campaigns.id, campaign.id))
      .returning();
    await tx
      .update(adSets)
      .set({ status, updatedAt: now })
      .where(and(eq(adSets.campaignId, campaign.id), ne(adSets.status, "archived")));
    const sets = await tx.select({ id: adSets.id }).from(adSets).where(eq(adSets.campaignId, campaign.id));
    const ids = sets.map((s) => s.id);
    if (ids.length) {
      await tx.update(ads).set({ status, updatedAt: now }).where(and(inArray(ads.adSetId, ids), ne(ads.status, "archived")));
    }
    await recordAudit(tx, actor, {
      action: "campaign.status_changed",
      entityType: "campaign",
      entityId: campaign.id,
      workspaceId: campaign.workspaceId,
      summary: `${campaign.status} -> ${status}`,
      metadata: { from: campaign.status, to: status },
    });
    return row;
  });
  return serializeCampaign(updated);
}

export async function requestBudgetChange(actor: SessionActor, idRaw: string, input: unknown) {
  const data = budgetSchema.parse(input);
  const db = getDb();
  const campaign = await loadCampaign(db, idRaw);

  if (actor.role === "owner") {
    await assertWorkspaceOwner(actor, campaign.workspaceId);
    const [updated] = await db
      .update(campaigns)
      .set({ dailyBudget: String(data.dailyBudget), updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id))
      .returning();
    return { applied: true, status: "approved", campaign: serializeCampaign(updated) };
  }

  await assertWorkspacePermission(actor, campaign.workspaceId, "adjust_budgets");
  const wsRows = await db.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, campaign.workspaceId)).limit(1);
  if (!wsRows[0]) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const [approval] = await db
    .insert(approvals)
    .values({
      workspaceId: campaign.workspaceId,
      freelancerId: actor.freelancerProfileId,
      createdById: actor.id,
      type: "budget_change",
      title: `Budget change: ${campaign.name}`,
      summary: data.reason || `Requested $${data.dailyBudget}/day (currently $${Number(campaign.dailyBudget).toFixed(2)}/day)`,
      beforePayload: { dailyBudget: Number(campaign.dailyBudget) },
      afterPayload: { dailyBudget: data.dailyBudget },
      payload: { campaignId: campaign.id, from: Number(campaign.dailyBudget), to: data.dailyBudget, reason: data.reason ?? null },
      status: "pending",
    })
    .returning();
  await notifyUsers(db, [wsRows[0].ownerId], {
    title: "Budget change needs approval",
    body: `${actor.name} requested $${data.dailyBudget}/day on “${campaign.name}”.`,
    href: "/app/approvals",
  });
  return serializeApproval(approval);
}

export async function createAdSet(actor: SessionActor, campaignIdRaw: string, input: unknown) {
  const data = adSetCreateSchema.parse(input);
  const db = getDb();
  const campaign = await loadCampaign(db, campaignIdRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);

  const defaultStatus: "draft" | "active" = campaign.status === "active" ? "active" : "draft";
  const [created] = await db
    .insert(adSets)
    .values({
      campaignId: campaign.id,
      name: data.name,
      targeting: data.targeting ?? null,
      dailyBudget: String(data.dailyBudget ?? Number(campaign.dailyBudget)),
      status: data.status ?? defaultStatus,
    })
    .returning();
  return serializeAdSet(created);
}

async function loadAdSetWithCampaign(db: Db, idRaw: string) {
  const id = uuidParam(idRaw, "Ad set");
  const rows = await db
    .select({ adSet: adSets, campaign: campaigns })
    .from(adSets)
    .innerJoin(campaigns, eq(campaigns.id, adSets.campaignId))
    .where(eq(adSets.id, id))
    .limit(1);
  if (!rows[0]) throw new AppError({ message: "Ad set not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function updateAdSet(actor: SessionActor, idRaw: string, input: unknown) {
  const data = adSetPatchSchema.parse(input);
  const db = getDb();
  const { adSet, campaign } = await loadAdSetWithCampaign(db, idRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);
  const patch: Partial<typeof adSets.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) patch.name = data.name;
  if (data.targeting !== undefined) patch.targeting = data.targeting || null;
  if (data.dailyBudget !== undefined) patch.dailyBudget = String(data.dailyBudget);
  if (data.status !== undefined) patch.status = data.status;
  const [updated] = await db.update(adSets).set(patch).where(eq(adSets.id, adSet.id)).returning();
  return serializeAdSet(updated);
}

export async function deleteAdSet(actor: SessionActor, idRaw: string) {
  const db = getDb();
  const { adSet, campaign } = await loadAdSetWithCampaign(db, idRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);

  await db.transaction(async (tx) => {
    await tx.delete(ads).where(eq(ads.adSetId, adSet.id));
    await tx.delete(adSets).where(eq(adSets.id, adSet.id));
  });
  return { ok: true };
}

export async function createAd(actor: SessionActor, adSetIdRaw: string, input: unknown) {
  const data = adInputSchema.parse(input);
  const db = getDb();
  const { adSet, campaign } = await loadAdSetWithCampaign(db, adSetIdRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);

  if (data.creativeId) {
    await validateConnectionAndCreatives(db, {
      workspaceId: campaign.workspaceId,
      platform: campaign.platform,
      creativeIds: [data.creativeId],
    });
  }

  const [created] = await db
    .insert(ads)
    .values({
      adSetId: adSet.id,
      creativeId: data.creativeId ?? null,
      name: data.name,
      format: data.format,
      headline: data.headline ?? null,
      primaryText: data.primaryText ?? null,
      destinationUrl: data.destinationUrl || null,
      status: adSet.status === "active" && campaign.status === "active" ? "active" : "draft",
    })
    .returning();
  return serializeAd(created);
}

async function loadAdWithCampaign(db: Db, idRaw: string) {
  const id = uuidParam(idRaw, "Ad");
  const rows = await db
    .select({ ad: ads, adSet: adSets, campaign: campaigns })
    .from(ads)
    .innerJoin(adSets, eq(adSets.id, ads.adSetId))
    .innerJoin(campaigns, eq(campaigns.id, adSets.campaignId))
    .where(eq(ads.id, id))
    .limit(1);
  if (!rows[0]) throw new AppError({ message: "Ad not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function updateAd(actor: SessionActor, idRaw: string, input: unknown) {
  const data = adPatchSchema.parse(input);
  const db = getDb();
  const { ad, campaign } = await loadAdWithCampaign(db, idRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);
  if (data.creativeId) {
    await validateConnectionAndCreatives(db, {
      workspaceId: campaign.workspaceId,
      platform: campaign.platform,
      creativeIds: [data.creativeId],
    });
  }
  const patch: Partial<typeof ads.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) patch.name = data.name;
  if (data.format !== undefined) patch.format = data.format;
  if (data.headline !== undefined) patch.headline = data.headline || null;
  if (data.primaryText !== undefined) patch.primaryText = data.primaryText || null;
  if (data.destinationUrl !== undefined) patch.destinationUrl = data.destinationUrl || null;
  if (data.creativeId !== undefined) patch.creativeId = data.creativeId;
  if (data.status !== undefined) patch.status = data.status;
  const [updated] = await db.update(ads).set(patch).where(eq(ads.id, ad.id)).returning();
  return serializeAd(updated);
}

export async function deleteAd(actor: SessionActor, idRaw: string) {
  const db = getDb();
  const { ad, campaign } = await loadAdWithCampaign(db, idRaw);
  await assertWorkspaceOwner(actor, campaign.workspaceId);
  await db.delete(ads).where(eq(ads.id, ad.id));
  return { ok: true };
}
