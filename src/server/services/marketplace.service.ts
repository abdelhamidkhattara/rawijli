import "server-only";

import { and, asc, count, desc, eq, gte, ilike, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import {
  campaigns,
  contracts,
  directMessages,
  disputeEvents,
  disputes,
  freelancerProfiles,
  grants,
  invitations,
  jobBriefs,
  milestones,
  proposals,
  threads,
  transactions,
  users,
  workspaces,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { getCachedPublicJson, setCachedPublicJson } from "@/server/redis/cache";
import {
  assertRole,
  assertWorkspaceAccess,
  assertWorkspaceOwner,
  forbidden,
  normalizePermissions,
  resolveWorkspaceId,
} from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import {
  num,
  serializeContract,
  serializeDispute,
  serializeDisputeEvent,
  serializeGrant,
  serializeInvitation,
  serializeJob,
  serializeMilestone,
  serializeProposal,
  serializeTransaction,
} from "@/server/serializers";
import { dateOnlySchema, fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import { loadFreelancerBundles, loadFreelancerById } from "@/server/db/queries";
import { getPaymentProvider } from "@/server/payments/registry";
import type { FreelancerProfile, Platform, Skill } from "@/shared/types/domain";

const SKILLS = ["media_buying", "graphic_design", "video_editing", "copywriting"] as const;
const PLATFORMS = ["meta", "tiktok"] as const;
const JOB_STATUSES = ["open", "reviewing", "hired", "closed"] as const;
const INVITE_STATUSES = ["open", "accepted", "declined"] as const;
const SORTS = ["rating", "reviews", "rate_asc", "rate_desc", "newest", "jobs"] as const;

/* ------------------------------------------------------------------ */
/* Freelancer directory                                                */
/* ------------------------------------------------------------------ */

function freelancerFilters(searchParams: URLSearchParams): SQL[] {
  const conditions: SQL[] = [
    eq(freelancerProfiles.vetting, "approved"),
    eq(freelancerProfiles.publicVisible, true),
    sql`${freelancerProfiles.userId} in (select "id" from "users" where "status" = 'active')`,
  ];
  const skill = (searchParams.get("skill") ?? "").trim();
  if (skill && skill !== "all") {
    if (!(SKILLS as readonly string[]).includes(skill)) throw fieldError("skill", `Expected one of: ${SKILLS.join(", ")}`);
    conditions.push(sql`${freelancerProfiles.skills} @> ${JSON.stringify([skill])}::jsonb`);
  }
  const platform = (searchParams.get("platform") ?? "").trim();
  if (platform && platform !== "all") {
    if (!(PLATFORMS as readonly string[]).includes(platform)) throw fieldError("platform", "Expected meta or tiktok");
    conditions.push(sql`${freelancerProfiles.platforms} @> ${JSON.stringify([platform])}::jsonb`);
  }
  const q = searchTerm(searchParams);
  if (q) {
    conditions.push(
      or(
        ilike(freelancerProfiles.name, `%${q}%`),
        ilike(freelancerProfiles.headline, `%${q}%`),
        ilike(freelancerProfiles.bio, `%${q}%`),
      )!,
    );
  }
  const minRatingRaw = (searchParams.get("min_rating") ?? "").trim();
  if (minRatingRaw) {
    const value = Number(minRatingRaw);
    if (!Number.isFinite(value) || value < 0 || value > 5) throw fieldError("min_rating", "Expected a number between 0 and 5");
    conditions.push(gte(freelancerProfiles.rating, String(value)));
  }
  const maxRateRaw = (searchParams.get("max_rate") ?? "").trim();
  if (maxRateRaw) {
    const value = Number(maxRateRaw);
    if (!Number.isFinite(value) || value < 0) throw fieldError("max_rate", "Expected a non-negative number");
    conditions.push(lte(freelancerProfiles.hourlyRate, String(value)));
  }
  const location = (searchParams.get("location") ?? "").trim();
  if (location) {
    if (location.length > 100) throw fieldError("location", "Location is too long");
    conditions.push(ilike(freelancerProfiles.location, `%${location}%`));
  }
  return conditions;
}

function parseDirectorySort(searchParams: URLSearchParams) {
  const raw = (searchParams.get("sort") ?? "rating").trim() || "rating";
  if (!(SORTS as readonly string[]).includes(raw)) throw fieldError("sort", `Expected one of: ${SORTS.join(", ")}`);
  switch (raw as (typeof SORTS)[number]) {
    case "jobs":
      return [desc(freelancerProfiles.completedJobs), desc(freelancerProfiles.rating)];
    case "reviews":
      return [desc(freelancerProfiles.reviews), desc(freelancerProfiles.rating)];
    case "rate_asc":
      return [asc(freelancerProfiles.hourlyRate), desc(freelancerProfiles.rating)];
    case "rate_desc":
      return [desc(freelancerProfiles.hourlyRate), desc(freelancerProfiles.rating)];
    case "newest":
      return [desc(freelancerProfiles.createdAt)];
    case "rating":
    default:
      return [desc(freelancerProfiles.rating), desc(freelancerProfiles.reviews), desc(freelancerProfiles.completedJobs)];
  }
}

async function orderedBundles(ids: string[]): Promise<FreelancerProfile[]> {
  if (ids.length === 0) return [];
  const bundles = await loadFreelancerBundles(getDb(), ids);
  const byId = new Map(bundles.map((b) => [b.id, b]));
  return ids.map((id) => byId.get(id)).filter((b): b is FreelancerProfile => Boolean(b));
}

/**
 * Public directory: approved + public-visible freelancers as a plain array.
 * Served via Redis versioned cache-aside (public anonymous data only — never sessions or private fields).
 */
export async function listPublicFreelancers(searchParams: URLSearchParams) {
  const canonical = Array.from(searchParams.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const material = `public-directory:${canonical}`;

  async function compute() {
    const db = getDb();
    const rows = await db
      .select({ id: freelancerProfiles.id })
      .from(freelancerProfiles)
      .where(and(...freelancerFilters(searchParams)))
      .orderBy(...parseDirectorySort(searchParams));
    return orderedBundles(rows.map((r) => r.id));
  }

  const cached = await getCachedPublicJson<Awaited<ReturnType<typeof compute>>>(material);
  if (cached !== null) return cached;
  const result = await compute();
  await setCachedPublicJson(material, result);
  return result;
}

export async function publicFreelancerProfile(idRaw: string) {
  const id = uuidParam(idRaw, "Freelancer");
  const material = `public-profile:${id}`;

  async function compute() {
    const db = getDb();
    const rows = await db
      .select({ id: freelancerProfiles.id })
      .from(freelancerProfiles)
      .where(
        and(
          eq(freelancerProfiles.id, id),
          eq(freelancerProfiles.vetting, "approved"),
          eq(freelancerProfiles.publicVisible, true),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
    return loadFreelancerById(db, id);
  }

  const cached = await getCachedPublicJson<Awaited<ReturnType<typeof compute>>>(material);
  if (cached !== null) return cached;
  const result = await compute();
  if (result) await setCachedPublicJson(material, result);
  return result;
}

export async function listMarketplaceFreelancers(_actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 12, maxPerPage: 50 });
  const where = and(...freelancerFilters(searchParams));
  const db = getDb();
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(freelancerProfiles).where(where),
    db
      .select({ id: freelancerProfiles.id })
      .from(freelancerProfiles)
      .where(where)
      .orderBy(...parseDirectorySort(searchParams))
      .limit(perPage)
      .offset(offset),
  ]);
  return {
    items: await orderedBundles(rows.map((r) => r.id)),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function getFreelancerProfile(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Freelancer");
  const profile = await loadFreelancerById(getDb(), id);
  if (!profile) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
  if (profile.vetting === "approved") return profile;
  if (actor.role === "admin" || actor.freelancerProfileId === profile.id) return profile;
  throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
}

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */

function parseJobStatus(raw: string | null): (typeof JOB_STATUSES)[number] {
  const value = (raw ?? "").trim();
  if (!(JOB_STATUSES as readonly string[]).includes(value)) throw fieldError("status", `Expected one of: ${JOB_STATUSES.join(", ")}`);
  return value as (typeof JOB_STATUSES)[number];
}

export async function listJobs(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 10, maxPerPage: 50 });
  const db = getDb();
  const conditions: SQL[] = [];
  const statusRaw = (searchParams.get("status") ?? "").trim();
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();

  if (actor.role === "owner") {
    const workspaceId = await resolveWorkspaceId(actor, workspaceIdRaw);
    await assertWorkspaceOwner(actor, workspaceId);
    conditions.push(eq(jobBriefs.workspaceId, workspaceId));
    if (statusRaw) conditions.push(eq(jobBriefs.status, parseJobStatus(statusRaw)));
  } else if (actor.role === "freelancer") {
    if (workspaceIdRaw) {
      const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
      await assertWorkspaceAccess(actor, workspaceId);
      conditions.push(eq(jobBriefs.workspaceId, workspaceId));
    } else {
      const ownJobIds = actor.freelancerProfileId
        ? (await db.select({ jobId: proposals.jobId }).from(proposals).where(eq(proposals.freelancerId, actor.freelancerProfileId))).map((r) => r.jobId)
        : [];
      conditions.push(
        ownJobIds.length
          ? or(inArray(jobBriefs.status, ["open", "reviewing"]), inArray(jobBriefs.id, ownJobIds))!
          : inArray(jobBriefs.status, ["open", "reviewing"]),
      );
    }
    if (statusRaw) conditions.push(eq(jobBriefs.status, parseJobStatus(statusRaw)));
  } else {
    if (workspaceIdRaw) conditions.push(eq(jobBriefs.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
    if (statusRaw) conditions.push(eq(jobBriefs.status, parseJobStatus(statusRaw)));
  }

  const skill = (searchParams.get("skill") ?? "").trim();
  if (skill && skill !== "all") {
    if (!(SKILLS as readonly string[]).includes(skill)) throw fieldError("skill", `Expected one of: ${SKILLS.join(", ")}`);
    conditions.push(sql`${jobBriefs.skills} @> ${JSON.stringify([skill])}::jsonb`);
  }
  const platform = (searchParams.get("platform") ?? "").trim();
  if (platform && platform !== "all") {
    if (!(PLATFORMS as readonly string[]).includes(platform)) throw fieldError("platform", "Expected meta or tiktok");
    conditions.push(sql`${jobBriefs.platforms} @> ${JSON.stringify([platform])}::jsonb`);
  }

  const q = searchTerm(searchParams);
  if (q) conditions.push(or(ilike(jobBriefs.title, `%${q}%`), ilike(jobBriefs.description, `%${q}%`))!);
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(jobBriefs).where(where),
    db.select().from(jobBriefs).where(where).orderBy(desc(jobBriefs.createdAt)).limit(perPage).offset(offset),
  ]);
  const wsIds = Array.from(new Set(rows.map((r) => r.workspaceId)));
  const wsRows = wsIds.length
    ? await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, wsIds))
    : [];
  const wsNameById = new Map(wsRows.map((w) => [w.id, w.name]));
  return {
    items: rows.map((row) => serializeJob(row, wsNameById.get(row.workspaceId) ?? "Client workspace")),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

const jobCreateSchema = z.object({
  workspaceId: uuidSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(5000).nullable().optional(),
  skills: z.array(z.enum(SKILLS)).min(1).max(4),
  platforms: z.array(z.enum(PLATFORMS)).max(2).optional(),
  budget: z.coerce.number().positive().max(10_000_000),
  durationDays: z.coerce.number().int().min(1).max(365).default(14),
  aiGenerated: z.boolean().optional(),
});

const jobPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    skills: z.array(z.enum(SKILLS)).min(1).max(4).optional(),
    platforms: z.array(z.enum(PLATFORMS)).max(2).optional(),
    budget: z.coerce.number().positive().max(10_000_000).optional(),
    durationDays: z.coerce.number().int().min(1).max(365).optional(),
    status: z.enum(["open", "reviewing", "closed"]).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

function uniqueList<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}

export async function createJob(actor: SessionActor, input: unknown) {
  const data = jobCreateSchema.parse(input);
  await assertWorkspaceOwner(actor, data.workspaceId);
  const db = getDb();
  const [created] = await db
    .insert(jobBriefs)
    .values({
      workspaceId: data.workspaceId,
      ownerId: actor.id,
      title: data.title,
      description: data.description ? data.description : null,
      skills: uniqueList(data.skills),
      platforms: uniqueList(data.platforms ?? []),
      budget: data.budget.toFixed(2),
      durationDays: data.durationDays,
      status: "open",
      aiGenerated: data.aiGenerated === true,
    })
    .returning();
  await recordAudit(db, actor, {
    action: "job.created",
    entityType: "job_brief",
    entityId: created.id,
    workspaceId: data.workspaceId,
    summary: `Created job brief “${created.title}”`,
    metadata: { budget: data.budget, aiGenerated: created.aiGenerated },
  });
  return serializeJob(created);
}

const aiDraftSchema = z.object({ workspaceId: uuidSchema });

/** Deterministically drafts a brief from the workspace's weakest campaign (no external AI call). */
export async function aiDraftJob(actor: SessionActor, input: unknown) {
  const data = aiDraftSchema.parse(input);
  const workspace = await assertWorkspaceOwner(actor, data.workspaceId);
  const db = getDb();
  const rows = await db.select().from(campaigns).where(eq(campaigns.workspaceId, data.workspaceId));
  const all = rows.map((row) => ({
    name: row.name,
    platform: row.platform as Platform,
    status: row.status,
    spend: num(row.spend),
    revenue: num(row.revenue),
    roas: num(row.roas),
    dailyBudget: num(row.dailyBudget),
  }));
  const active = all.filter((c) => c.status === "active");
  const pool = active.length > 0 ? active : all;
  const withSpend = pool.filter((c) => c.spend > 0);
  const candidates = withSpend.length > 0 ? withSpend : pool;
  const worst = candidates.slice().sort((a, b) => a.roas - b.roas || b.spend - a.spend)[0];

  const activeSpend = active.reduce((a, c) => a + c.spend, 0);
  const activeRevenue = active.reduce((a, c) => a + c.revenue, 0);
  const blended = activeSpend > 0 ? activeRevenue / activeSpend : 0;

  if (!worst) {
    return {
      title: "Launch the first paid campaign sprint",
      description: `AI brief: ${workspace.name} has no campaign performance data yet. Need a media buyer to structure prospecting and retargeting, define a testing budget, and launch the first campaigns inside Rawijli's approval queue.`,
      skills: ["media_buying"] as Skill[],
      platforms: [] as Platform[],
      budget: 1200,
      durationDays: 14,
      aiGenerated: true,
    };
  }

  const platformLabel = worst.platform === "meta" ? "Meta" : "TikTok";
  const leaking = worst.roas < 1.5;
  const title = leaking
    ? `Pause the leak - ${platformLabel} buyer sprint`
    : `Scale the winner - ${platformLabel} buyer sprint`;
  const blendedLine = activeSpend > 0 ? ` The active account blend is ${blended.toFixed(2)}x.` : "";
  const description = leaking
    ? `AI brief: ${worst.name} is at ${worst.roas.toFixed(2)}x ROAS on $${worst.spend.toFixed(0)} spend (${platformLabel}).${blendedLine} Need a buyer to pause or rebuild the weakest ad set, protect top performers, and ship a 14-day recovery plan inside Rawijli's approval queue.`
    : `AI brief: ${worst.name} is the weakest active campaign at ${worst.roas.toFixed(2)}x ROAS on $${worst.spend.toFixed(0)} spend (${platformLabel}).${blendedLine} Need a buyer to tighten targeting, refresh creative, and find the next scaling angle inside Rawijli's approval queue.`;
  const base = worst.dailyBudget > 0 ? worst.dailyBudget * 14 : Math.max(800, activeSpend * 0.25);
  const budget = Math.min(10_000, Math.max(500, Math.round(base / 50) * 50));

  return {
    title,
    description,
    skills: ["media_buying"] as Skill[],
    platforms: [worst.platform] as Platform[],
    budget,
    durationDays: 14,
    aiGenerated: true,
  };
}

async function loadJob(db: ReturnType<typeof getDb>, idRaw: string) {
  const id = uuidParam(idRaw, "Job brief");
  const rows = await db.select().from(jobBriefs).where(eq(jobBriefs.id, id)).limit(1);
  if (!rows[0]) throw new AppError({ message: "Job brief not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function updateJob(actor: SessionActor, idRaw: string, input: unknown) {
  const data = jobPatchSchema.parse(input);
  const db = getDb();
  const job = await loadJob(db, idRaw);
  await assertWorkspaceOwner(actor, job.workspaceId);
  if (job.status === "hired") {
    throw new AppError({ message: "Hired briefs can no longer be edited.", status: 409, code: "CONFLICT" });
  }
  const patch: Partial<typeof jobBriefs.$inferInsert> = { updatedAt: new Date() };
  if (data.title !== undefined) patch.title = data.title;
  if (data.description !== undefined) patch.description = data.description ? data.description : null;
  if (data.skills !== undefined) patch.skills = uniqueList(data.skills);
  if (data.platforms !== undefined) patch.platforms = uniqueList(data.platforms);
  if (data.budget !== undefined) patch.budget = data.budget.toFixed(2);
  if (data.durationDays !== undefined) patch.durationDays = data.durationDays;
  if (data.status !== undefined) patch.status = data.status;
  const [updated] = await db.update(jobBriefs).set(patch).where(eq(jobBriefs.id, job.id)).returning();
  await recordAudit(db, actor, {
    action: "job.updated",
    entityType: "job_brief",
    entityId: job.id,
    workspaceId: job.workspaceId,
    summary: `Updated job brief “${updated.title}”`,
    metadata: { changed: Object.keys(data), statusFrom: job.status, statusTo: updated.status },
  });
  return serializeJob(updated);
}

const proposeSchema = z.object({
  cover: z.string().trim().min(1).max(10000),
  bid: z.coerce.number().min(1).max(10_000_000),
  days: z.coerce.number().int().min(1).max(365),
  attachments: z.array(z.unknown()).max(50).nullable().optional(),
});

/** Legacy upsert: one proposal per (job, freelancer); re-submitting resets status to 'sent'. */
export async function proposeToJob(actor: SessionActor, jobIdRaw: string, input: unknown) {
  assertRole(actor, ["freelancer"]);
  if (!actor.freelancerProfileId) throw forbidden("Only freelancers can send proposals.");
  const data = proposeSchema.parse(input);
  const db = getDb();
  const profileRows = await db.select().from(freelancerProfiles).where(eq(freelancerProfiles.id, actor.freelancerProfileId)).limit(1);
  const profile = profileRows[0];
  if (!profile) throw forbidden("Only freelancers can send proposals.");
  if (profile.vetting !== "approved" || actor.status !== "active") {
    throw forbidden("Complete freelancer vetting before submitting proposals.");
  }

  const job = await loadJob(db, jobIdRaw);
  if (job.status !== "open") {
    throw new AppError({ message: "This brief is not accepting proposals.", status: 409, code: "CONFLICT" });
  }
  const existing = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.jobId, job.id), eq(proposals.freelancerId, profile.id)))
    .limit(1);
  const now = new Date();

  const [row] = await db
    .insert(proposals)
    .values({
      jobId: job.id,
      freelancerId: profile.id,
      cover: data.cover,
      bid: data.bid.toFixed(2),
      days: data.days,
      attachments: data.attachments ?? null,
      status: "sent",
    })
    .onConflictDoUpdate({
      target: [proposals.jobId, proposals.freelancerId],
      set: {
        cover: data.cover,
        bid: data.bid.toFixed(2),
        days: data.days,
        attachments: data.attachments ?? null,
        status: "sent",
        updatedAt: now,
      },
    })
    .returning();
  const created = row;

  await notifyUsers(db, [job.ownerId], {
    title: "New proposal received",
    body: `${profile.name} proposed $${data.bid.toFixed(0)} for “${job.title}”.`,
    href: "/app/jobs",
  });
  await recordAudit(db, actor, {
    action: "proposal.submitted",
    entityType: "proposal",
    entityId: created.id,
    workspaceId: job.workspaceId,
    summary: existing[0] ? `Proposal updated for “${job.title}”` : `Proposal submitted for “${job.title}”`,
    metadata: { jobId: job.id, freelancerId: profile.id, bid: data.bid, days: data.days, resubmitted: Boolean(existing[0]) },
  });
  return serializeProposal(created);
}

const milestoneInputSchema = z.object({
  title: z.string().trim().min(1).max(190),
  amount: z.coerce.number().min(0.01).max(10_000_000),
  dueDate: dateOnlySchema.nullable().optional(),
});

const hireSchema = z.object({
  workspaceId: uuidSchema,
  jobId: uuidSchema.nullable().optional(),
  freelancerId: uuidSchema,
  title: z.string().trim().min(1).max(190).optional(),
  amount: z.coerce.number().min(1).max(10_000_000).optional(),
  terms: z.string().trim().max(10000).nullable().optional(),
  milestones: z.array(milestoneInputSchema).min(1).max(20).optional(),
});

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function assertMilestoneTotalMatches(amount: number, milestones: Array<{ amount: number }>) {
  const total = round2(milestones.reduce((sum, m) => round2(sum + m.amount), 0));
  if (Math.abs(total - round2(amount)) > 0.01) {
    throw fieldError("milestones", "Milestone amounts must equal the contract amount.");
  }
}

async function loadApprovedFreelancer(db: ReturnType<typeof getDb>, freelancerIdRaw: string) {
  const freelancerId = uuidParam(freelancerIdRaw, "Freelancer");
  const freelancerRows = await db.select().from(freelancerProfiles).where(eq(freelancerProfiles.id, freelancerId)).limit(1);
  const freelancer = freelancerRows[0];
  if (!freelancer) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
  if (freelancer.vetting !== "approved") throw fieldError("freelancerId", "Only approved freelancers can be hired.");
  const userRows = await db.select({ status: users.status }).from(users).where(eq(users.id, freelancer.userId)).limit(1);
  if (userRows[0]?.status !== "active") {
    throw new AppError({ message: "This freelancer is not active.", status: 422, code: "VALIDATION_ERROR" });
  }
  return freelancer;
}

async function assertNoDuplicateActiveContract(
  db: ReturnType<typeof getDb>,
  workspaceId: string,
  freelancerId: string,
  jobId: string | null,
) {
  const conditions: SQL[] = [
    eq(contracts.workspaceId, workspaceId),
    eq(contracts.freelancerId, freelancerId),
    eq(contracts.status, "active"),
  ];
  if (jobId) conditions.push(eq(contracts.jobId, jobId));
  const rows = await db.select({ id: contracts.id }).from(contracts).where(and(...conditions)).limit(1);
  if (rows[0]) {
    throw new AppError({ message: "An active contract already exists for this engagement.", status: 409, code: "CONFLICT" });
  }
}

type HireJobRow = typeof jobBriefs.$inferSelect | null;
type WorkspaceRow = typeof workspaces.$inferSelect;
type FreelancerRow = typeof freelancerProfiles.$inferSelect;

async function insertContractBundle(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  opts: {
    actor: SessionActor;
    workspace: WorkspaceRow;
    freelancer: FreelancerRow;
    job: HireJobRow;
    title: string;
    amount: number;
    terms?: string | null;
    milestones: Array<{ title: string; amount: number; dueDate: string | null }>;
  },
) {
  const { actor, workspace, freelancer, job, title, amount } = opts;
  const now = new Date();
  const [contract] = await tx
    .insert(contracts)
    .values({
      workspaceId: workspace.id,
      freelancerId: freelancer.id,
      jobId: job ? job.id : null,
      title,
      amount: amount.toFixed(2),
      terms: opts.terms ?? null,
      status: "active",
      startedAt: now,
    })
    .returning();

  const milestoneRows = await tx
    .insert(milestones)
    .values(
      opts.milestones.map((m) => ({
        contractId: contract.id,
        title: m.title,
        amount: m.amount.toFixed(2),
        status: "pending" as const,
        dueDate: m.dueDate,
        done: false,
      })),
    )
    .returning();

  // Grants: hire enables analytics + creative uploads by default; existing permission choices are preserved.
  const existingGrantRows = await tx
    .select()
    .from(grants)
    .where(and(eq(grants.workspaceId, workspace.id), eq(grants.freelancerId, freelancer.id)))
    .limit(1);
  const existingGrant = existingGrantRows[0];
  let grantRow: typeof grants.$inferSelect;
  if (existingGrant) {
    const [updated] = await tx
      .update(grants)
      .set({
        accessEnabled: true,
        permissions: {
          ...normalizePermissions(existingGrant.permissions),
          view_analytics: true,
          upload_creatives: true,
        },
        updatedAt: now,
      })
      .where(eq(grants.id, existingGrant.id))
      .returning();
    grantRow = updated;
  } else {
    const [created] = await tx
      .insert(grants)
      .values({
        workspaceId: workspace.id,
        freelancerId: freelancer.id,
        accessEnabled: true,
        permissions: normalizePermissions({ view_analytics: true, upload_creatives: true }),
      })
      .returning();
    grantRow = created;
  }

  const payments = getPaymentProvider();
  const holdPayment = payments.hold(amount, contract.id);
  await tx.insert(transactions).values({
    contractId: contract.id,
    workspaceId: workspace.id,
    type: "escrow_hold",
    status: "held",
    amount: amount.toFixed(2),
    currency: workspace.currency,
    providerReference: holdPayment.reference,
    metadata: {
      jobId: job ? job.id : null,
      freelancerId: freelancer.id,
      providerReference: holdPayment.reference,
      paymentDriver: payments.driver,
      isSandbox: payments.driver === "sandbox",
    },
  });

  if (job) {
    await tx
      .update(jobBriefs)
      .set({ status: "hired", updatedAt: now })
      .where(eq(jobBriefs.id, job.id));
    await tx
      .update(proposals)
      .set({ status: "accepted" })
      .where(and(eq(proposals.jobId, job.id), eq(proposals.freelancerId, freelancer.id)));
    await tx
      .update(proposals)
      .set({ status: "declined" })
      .where(and(eq(proposals.jobId, job.id), ne(proposals.freelancerId, freelancer.id)));
  }

  // Direct message thread so both parties can talk inside Rawijli.
  const existingThreads = await tx
    .select()
    .from(threads)
    .where(sql`${threads.participants} @> ${JSON.stringify([actor.id, freelancer.userId])}::jsonb`);
  const existingThread = existingThreads.find((t) => Array.isArray(t.participants) && t.participants.length === 2);
  const intro = job
    ? `I've hired you for “${title}” — the milestones are on your contracts page. Let's get started.`
    : `I've opened a contract for you: “${title}” — the milestones are on your contracts page. Let's get started.`;
  let threadId: string;
  if (existingThread) {
    threadId = existingThread.id;
    await tx
      .update(threads)
      .set({ lastMessage: intro.slice(0, 240), updatedAt: now, workspaceId: existingThread.workspaceId ?? workspace.id })
      .where(eq(threads.id, existingThread.id));
  } else {
    const [createdThread] = await tx
      .insert(threads)
      .values({
        workspaceId: workspace.id,
        participants: [actor.id, freelancer.userId].sort(),
        lastMessage: intro.slice(0, 240),
      })
      .returning();
    threadId = createdThread.id;
  }
  await tx.insert(directMessages).values({
    threadId,
    fromId: actor.id,
    body: intro,
  });

  await notifyUsers(tx, [freelancer.userId], {
    title: "You were hired",
    body: `${actor.name} hired you for “${title}” at ${workspace.name}.`,
    href: job ? "/pro" : "/pro/contracts",
  });

  await recordAudit(tx, actor, {
    action: job ? "contract.hired" : "contract.created",
    entityType: "contract",
    entityId: contract.id,
    workspaceId: workspace.id,
    summary: `Created contract “${title}” for ${freelancer.name}`,
    metadata: {
      jobId: job ? job.id : null,
      freelancerId: freelancer.id,
      amount,
      milestoneCount: milestoneRows.length,
      milestoneTotal: opts.milestones.reduce((s, m) => round2(s + m.amount), 0),
    },
  });

  return { contract, milestoneRows, grantRow };
}

export async function hire(actor: SessionActor, input: unknown) {
  const data = hireSchema.parse(input);
  const workspace = await assertWorkspaceOwner(actor, data.workspaceId);
  const db = getDb();

  let job: typeof jobBriefs.$inferSelect | undefined;
  if (data.jobId) {
    const jobRows = await db
      .select()
      .from(jobBriefs)
      .where(and(eq(jobBriefs.id, data.jobId), eq(jobBriefs.workspaceId, data.workspaceId)))
      .limit(1);
    job = jobRows[0];
    if (!job) throw new AppError({ message: "Job brief not found", status: 404, code: "NOT_FOUND" });
    if (job.status === "hired") {
      throw new AppError({ message: "This brief already has a contract.", status: 409, code: "CONFLICT" });
    }
  }

  const freelancer = await loadApprovedFreelancer(db, data.freelancerId);
  await assertNoDuplicateActiveContract(db, workspace.id, freelancer.id, job ? job.id : null);

  const rawAmount = data.amount ?? (job ? num(job.budget) : data.milestones ? data.milestones.reduce((s, m) => s + m.amount, 0) : 0);
  const amount = round2(rawAmount);
  if (amount <= 0) throw fieldError("amount", "Contract amount must be greater than zero.");
  const title = data.title ?? job?.title ?? `Contract for ${freelancer.name}`;
  const inputMilestones =
    data.milestones && data.milestones.length > 0
      ? data.milestones.map((m) => ({ title: m.title, amount: round2(m.amount), dueDate: m.dueDate ?? null }))
      : (() => {
          const kickoff = round2(amount * 0.3);
          return [
            { title: "Kickoff", amount: kickoff, dueDate: null },
            { title: "Delivery", amount: round2(amount - kickoff), dueDate: null },
          ];
        })();
  assertMilestoneTotalMatches(amount, inputMilestones);

  const result = await db.transaction(async (tx) =>
    insertContractBundle(tx, {
      actor,
      workspace,
      freelancer,
      job: job ?? null,
      title,
      amount,
      terms: data.terms ?? null,
      milestones: inputMilestones,
    }),
  );

  return {
    contract: serializeContract(result.contract, result.milestoneRows),
    grant: serializeGrant(result.grantRow),
  };
}

/* ------------------------------------------------------------------ */
/* Invitations                                                         */
/* ------------------------------------------------------------------ */

function parseInviteStatus(raw: string | null) {
  const value = (raw ?? "").trim();
  if (!(INVITE_STATUSES as readonly string[]).includes(value)) throw fieldError("status", `Expected one of: ${INVITE_STATUSES.join(", ")}`);
  return value;
}

export async function listInvitations(actor: SessionActor, searchParams: URLSearchParams) {
  const db = getDb();
  const conditions: SQL[] = [];
  const statusRaw = (searchParams.get("status") ?? "").trim();
  if (statusRaw) conditions.push(eq(invitations.status, parseInviteStatus(statusRaw)));

  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) return [];
    conditions.push(eq(invitations.freelancerId, actor.freelancerProfileId));
  } else if (actor.role === "owner") {
    const workspaceId = await resolveWorkspaceId(actor, searchParams.get("workspaceId"));
    await assertWorkspaceOwner(actor, workspaceId);
    conditions.push(eq(invitations.workspaceId, workspaceId));
  } else if (searchParams.get("workspaceId")) {
    conditions.push(eq(invitations.workspaceId, uuidParam(searchParams.get("workspaceId") ?? "", "Workspace")));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db.select().from(invitations).where(where).orderBy(desc(invitations.createdAt));
  return rows.map(serializeInvitation);
}

const inviteCreateSchema = z.object({
  workspaceId: uuidSchema,
  freelancerId: uuidSchema,
  jobId: uuidSchema.nullable().optional(),
  reason: z.string().trim().max(3000).nullable().optional(),
});

export async function createInvitation(actor: SessionActor, input: unknown) {
  const data = inviteCreateSchema.parse(input);
  const workspace = await assertWorkspaceOwner(actor, data.workspaceId);
  const db = getDb();
  const freelancerRows = await db.select().from(freelancerProfiles).where(eq(freelancerProfiles.id, data.freelancerId)).limit(1);
  const freelancer = freelancerRows[0];
  if (!freelancer) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });
  if (freelancer.vetting !== "approved") throw fieldError("freelancerId", "Only approved freelancers can be invited.");

  const existing = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.workspaceId, workspace.id),
        eq(invitations.freelancerId, freelancer.id),
        eq(invitations.status, "open"),
      ),
    )
    .limit(1);
  if (existing[0]) {
    throw new AppError({ message: "An open invitation already exists for this freelancer.", status: 409, code: "CONFLICT" });
  }

  let jobId: string | null = null;
  if (data.jobId) {
    const jobRows = await db
      .select({ id: jobBriefs.id })
      .from(jobBriefs)
      .where(and(eq(jobBriefs.id, data.jobId), eq(jobBriefs.workspaceId, workspace.id)))
      .limit(1);
    if (!jobRows[0]) throw fieldError("jobId", "Job brief not found in this workspace");
    jobId = jobRows[0].id;
  }

  const [created] = await db
    .insert(invitations)
    .values({
      workspaceId: workspace.id,
      freelancerId: freelancer.id,
      jobId,
      reason: data.reason ? data.reason : null,
      status: "open",
    })
    .returning();
  await notifyUsers(db, [freelancer.userId], {
    title: `${workspace.name} invited you`,
    body: data.reason || `${actor.name} wants to work with you on Rawijli.`,
    href: "/pro",
  });
  await recordAudit(db, actor, {
    action: "invitation.created",
    entityType: "invitation",
    entityId: created.id,
    workspaceId: workspace.id,
    summary: `Invited ${freelancer.name} to ${workspace.name}`,
    metadata: { freelancerId: freelancer.id },
  });
  return serializeInvitation(created);
}

const inviteResponseSchema = z.object({ accept: z.boolean() });

export async function respondInvitation(actor: SessionActor, idRaw: string, input: unknown) {
  const data = inviteResponseSchema.parse(input);
  const id = uuidParam(idRaw, "Invitation");
  const db = getDb();
  const rows = await db.select().from(invitations).where(eq(invitations.id, id)).limit(1);
  const invitation = rows[0];
  if (!invitation) throw new AppError({ message: "Invitation not found", status: 404, code: "NOT_FOUND" });

  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId || invitation.freelancerId !== actor.freelancerProfileId) throw forbidden();
    if (invitation.status !== "open") {
      throw new AppError({ message: `This invitation was already ${invitation.status}.`, status: 409, code: "CONFLICT" });
    }
    const nextStatus = data.accept ? "accepted" : "declined";
    const updated = await db.transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(invitations)
        .set({ status: nextStatus, updatedAt: now })
        .where(eq(invitations.id, invitation.id))
        .returning();

      if (data.accept) {
        const existingGrantRows = await tx
          .select()
          .from(grants)
          .where(and(eq(grants.workspaceId, invitation.workspaceId), eq(grants.freelancerId, invitation.freelancerId)))
          .limit(1);
        const existingGrant = existingGrantRows[0];
        if (existingGrant) {
          await tx
            .update(grants)
            .set({
              accessEnabled: true,
              permissions: { ...normalizePermissions(existingGrant.permissions), view_analytics: true },
              updatedAt: now,
            })
            .where(eq(grants.id, existingGrant.id));
        } else {
          await tx.insert(grants).values({
            workspaceId: invitation.workspaceId,
            freelancerId: invitation.freelancerId,
            accessEnabled: true,
            permissions: normalizePermissions({ view_analytics: true }),
          });
        }
      }

      // Legacy job-scoped invitation accept also records a proposal on the open brief.
      if (invitation.jobId) {
        const jobRows = await tx.select().from(jobBriefs).where(eq(jobBriefs.id, invitation.jobId)).limit(1);
        const job = jobRows[0];
        if (job && job.status === "open") {
          const cover = `I accepted your AI-matched invitation. ${invitation.reason ?? ""}`;
          const nowIso = new Date();
          await tx
            .insert(proposals)
            .values({
              jobId: job.id,
              freelancerId: invitation.freelancerId,
              cover,
              bid: job.budget,
              days: job.durationDays,
              status: "sent",
            })
            .onConflictDoUpdate({
              target: [proposals.jobId, proposals.freelancerId],
              set: { cover, bid: job.budget, days: job.durationDays, status: "sent", updatedAt: nowIso },
            });
        }
      }

      const wsRows = await tx.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, invitation.workspaceId)).limit(1);
      if (wsRows[0]) {
        await notifyUsers(tx, [wsRows[0].ownerId], {
          title: data.accept ? "Invitation accepted" : "Invitation declined",
          body: `${actor.name} ${data.accept ? "accepted" : "declined"} your invitation.`,
          href: "/app/team",
        });
      }
      await recordAudit(tx, actor, {
        action: data.accept ? "invitation.accepted" : "invitation.declined",
        entityType: "invitation",
        entityId: invitation.id,
        workspaceId: invitation.workspaceId,
        summary: `Invitation ${nextStatus}`,
        metadata: { freelancerId: invitation.freelancerId, accept: data.accept },
      });
      return row;
    });
    return serializeInvitation(updated);
  }

  if (actor.role === "owner") {
    await assertWorkspaceOwner(actor, invitation.workspaceId);
    if (data.accept) throw fieldError("accept", "Owners can only decline invitations.");
    if (invitation.status !== "open") {
      throw new AppError({ message: `This invitation was already ${invitation.status}.`, status: 409, code: "CONFLICT" });
    }
    const [updated] = await db
      .update(invitations)
      .set({ status: "declined", updatedAt: new Date() })
      .where(eq(invitations.id, invitation.id))
      .returning();
    await recordAudit(db, actor, {
      action: "invitation.declined",
      entityType: "invitation",
      entityId: invitation.id,
      workspaceId: invitation.workspaceId,
      summary: "Owner declined/closed open invitation",
      metadata: { freelancerId: invitation.freelancerId, accept: false },
    });
    return serializeInvitation(updated);
  }

  throw forbidden();
}

export async function deleteInvitation(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Invitation");
  const db = getDb();
  const rows = await db.select().from(invitations).where(eq(invitations.id, id)).limit(1);
  const invitation = rows[0];
  if (!invitation) throw new AppError({ message: "Invitation not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspaceOwner(actor, invitation.workspaceId);
  await db.delete(invitations).where(eq(invitations.id, invitation.id));
  await recordAudit(db, actor, {
    action: "invitation.deleted",
    entityType: "invitation",
    entityId: invitation.id,
    workspaceId: invitation.workspaceId,
    summary: "Removed invitation",
    metadata: { freelancerId: invitation.freelancerId },
  });
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Contracts, milestones, disputes                                     */
/* ------------------------------------------------------------------ */

const milestoneActionSchema = z.object({ action: z.enum(["submit", "approve", "pay"]) });

export async function milestoneAction(actor: SessionActor, idRaw: string, input: unknown) {
  const { action } = milestoneActionSchema.parse(input);
  const id = uuidParam(idRaw, "Milestone");
  const db = getDb();

  const msRows = await db.select().from(milestones).where(eq(milestones.id, id)).limit(1);
  const milestone = msRows[0];
  if (!milestone) throw new AppError({ message: "Milestone not found", status: 404, code: "NOT_FOUND" });
  const contractRows = await db.select().from(contracts).where(eq(contracts.id, milestone.contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, contract.workspaceId)).limit(1);
  const workspace = wsRows[0];
  if (!workspace) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const isOwner = actor.role === "owner" && workspace.ownerId === actor.id;
  const isFreelancer = actor.role === "freelancer" && actor.freelancerProfileId === contract.freelancerId;
  if (!isOwner && !isFreelancer) throw forbidden();

  const freelancerUserRows = await db
    .select({ userId: freelancerProfiles.userId })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.id, contract.freelancerId))
    .limit(1);
  const freelancerUserId = freelancerUserRows[0]?.userId ?? null;
  const now = new Date();

  if (action === "submit") {
    if (!isFreelancer) throw forbidden("Only the freelancer can submit milestones.");
    if (contract.status !== "active") {
      throw new AppError({ message: "Only active contracts can be updated.", status: 409, code: "CONFLICT" });
    }
    if (milestone.status !== "pending") {
      throw new AppError({ message: "This milestone has already been submitted.", status: 409, code: "CONFLICT" });
    }
    const [updated] = await db
      .update(milestones)
      .set({ status: "submitted", updatedAt: now })
      .where(eq(milestones.id, milestone.id))
      .returning();
    await notifyUsers(db, [workspace.ownerId], {
      title: "Milestone submitted",
      body: `${actor.name} submitted “${milestone.title}” for review.`,
      href: "/app/contracts",
    });
    await recordAudit(db, actor, {
      action: "milestone.submitted",
      entityType: "milestone",
      entityId: milestone.id,
      workspaceId: contract.workspaceId,
      summary: `Milestone “${milestone.title}” submitted`,
      metadata: { contractId: contract.id, from: milestone.status, to: "submitted" },
    });
    return serializeMilestone(updated);
  }

  if (action === "approve") {
    if (!isOwner) throw forbidden("Only the workspace owner can approve milestones.");
    if (contract.status !== "active") {
      throw new AppError({ message: "Only active contracts can be updated.", status: 409, code: "CONFLICT" });
    }
    if (milestone.status !== "submitted") {
      throw new AppError({ message: "Only submitted milestones can be approved.", status: 409, code: "CONFLICT" });
    }
    const [updated] = await db
      .update(milestones)
      .set({ status: "approved", updatedAt: now })
      .where(eq(milestones.id, milestone.id))
      .returning();
    await notifyUsers(db, [freelancerUserId], {
      title: "Milestone approved",
      body: `“${milestone.title}” was approved and is ready to be paid.`,
      href: "/pro/contracts",
    });
    await recordAudit(db, actor, {
      action: "milestone.approved",
      entityType: "milestone",
      entityId: milestone.id,
      workspaceId: contract.workspaceId,
      summary: `Milestone “${milestone.title}” approved`,
      metadata: { contractId: contract.id, from: milestone.status, to: "approved" },
    });
    return serializeMilestone(updated);
  }

  // pay
  if (!isOwner) throw forbidden("Only the workspace owner can pay milestones.");
  if (contract.status !== "active") {
    throw new AppError({ message: "Only active contracts can be paid.", status: 409, code: "CONFLICT" });
  }
  if (milestone.status !== "approved" && milestone.status !== "submitted") {
    throw new AppError({ message: "Approve the milestone before releasing payment.", status: 409, code: "CONFLICT" });
  }
  const amount = num(milestone.amount);
  const rawFeePercent = Number(process.env.MARKETPLACE_FEE_PERCENT ?? 10);
  const feePercent = Number.isFinite(rawFeePercent) ? Math.max(0, rawFeePercent) : 10;
  const fee = round2((amount * feePercent) / 100);
  const payments = getPaymentProvider();

  const updated = await db.transaction(async (tx) => {
    const existingTx = await tx
      .select({ type: transactions.type, amount: transactions.amount, providerReference: transactions.providerReference })
      .from(transactions)
      .where(and(eq(transactions.contractId, contract.id), inArray(transactions.type, ["escrow_hold", "escrow_release"])));
    const holdRows = existingTx.filter((t) => t.type === "escrow_hold");
    const holdTotal = holdRows.reduce((s, t) => round2(s + num(t.amount)), 0);
    const releasedTotal = existingTx
      .filter((t) => t.type === "escrow_release")
      .reduce((s, t) => round2(s + num(t.amount)), 0);
    if (holdTotal > 0 && round2(releasedTotal + amount) > round2(holdTotal + 0.01)) {
      throw new AppError({ message: "This milestone exceeds the remaining escrow balance.", status: 409, code: "CONFLICT" });
    }

    const [row] = await tx
      .update(milestones)
      .set({ status: "paid", done: true, updatedAt: now })
      .where(eq(milestones.id, milestone.id))
      .returning();

    const holdRef = holdRows[0]?.providerReference ?? `sandbox_hold_${contract.id}`;
    const released = payments.release(holdRef, amount);
    const releaseRef = `${released.reference}_${milestone.id}`;
    await tx.insert(transactions).values({
      contractId: contract.id,
      workspaceId: contract.workspaceId,
      type: "escrow_release",
      status: "released",
      amount: amount.toFixed(2),
      currency: workspace.currency,
      providerReference: releaseRef,
      metadata: {
        milestoneId: milestone.id,
        providerReference: releaseRef,
        paymentDriver: payments.driver,
        isSandbox: payments.driver === "sandbox",
      },
    });

    if (fee > 0) {
      const feeRef = `${released.reference}_fee_${milestone.id}`;
      await tx.insert(transactions).values({
        contractId: contract.id,
        workspaceId: contract.workspaceId,
        type: "marketplace_fee",
        status: "completed",
        amount: fee.toFixed(2),
        currency: workspace.currency,
        providerReference: feeRef,
        metadata: {
          milestoneId: milestone.id,
          rate: feePercent / 100,
          basis: amount,
          providerReference: feeRef,
          paymentDriver: payments.driver,
          isSandbox: payments.driver === "sandbox",
        },
      });
    }

    const unpaid = await tx
      .select({ value: count() })
      .from(milestones)
      .where(and(eq(milestones.contractId, contract.id), ne(milestones.status, "paid")));
    if (Number(unpaid[0]?.value ?? 0) === 0) {
      await tx.update(contracts).set({ status: "completed", updatedAt: now }).where(eq(contracts.id, contract.id));
      await tx
        .update(transactions)
        .set({ status: "released" })
        .where(and(eq(transactions.contractId, contract.id), eq(transactions.type, "escrow_hold")));
    }
    await recordAudit(tx, actor, {
      action: "milestone.paid",
      entityType: "milestone",
      entityId: milestone.id,
      workspaceId: contract.workspaceId,
      summary: `Milestone “${milestone.title}” paid ($${amount.toFixed(2)})`,
      metadata: {
        contractId: contract.id,
        amount,
        fee,
        marketplaceFeeRate: feePercent / 100,
        paymentDriver: payments.driver,
        isSandbox: payments.driver === "sandbox",
        contractCompleted: Number(unpaid[0]?.value ?? 0) === 0,
      },
    });
    return row;
  });

  await notifyUsers(db, [freelancerUserId], {
    title: "Milestone payment released",
    body: `“${milestone.title}” · $${amount.toFixed(2)} was released.`,
    href: "/pro/contracts",
  });
  return serializeMilestone(updated);
}

const disputeSchema = z.object({ reason: z.string().trim().min(1).max(2000) });

export async function openDispute(actor: SessionActor, contractIdRaw: string, input: unknown) {
  const { reason } = disputeSchema.parse(input);
  const contractId = uuidParam(contractIdRaw, "Contract");
  const db = getDb();
  const contractRows = await db.select().from(contracts).where(eq(contracts.id, contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, contract.workspaceId)).limit(1);
  const workspace = wsRows[0];
  if (!workspace) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });

  const isOwner = actor.role === "owner" && workspace.ownerId === actor.id;
  const isFreelancer = actor.role === "freelancer" && actor.freelancerProfileId === contract.freelancerId;
  if (!isOwner && !isFreelancer) throw forbidden();
  if (contract.status !== "active") {
    throw new AppError({ message: "Only active contracts can be disputed.", status: 409, code: "CONFLICT" });
  }

  const dispute = await db.transaction(async (tx) => {
    const now = new Date();
    const [created] = await tx
      .insert(disputes)
      .values({ contractId: contract.id, openedBy: actor.id, reason, status: "open" })
      .returning();
    await tx.insert(disputeEvents).values({
      disputeId: created.id,
      actorId: actor.id,
      status: "open",
      comment: reason,
      createdAt: now,
    });
    await tx.update(contracts).set({ status: "disputed", updatedAt: now }).where(eq(contracts.id, contract.id));
    await recordAudit(tx, actor, {
      action: "dispute.opened",
      entityType: "dispute",
      entityId: created.id,
      workspaceId: contract.workspaceId,
      summary: `Dispute opened on “${contract.title}”`,
      metadata: { contractId: contract.id, reason },
    });

    if (isFreelancer) {
      await notifyUsers(tx, [workspace.ownerId], {
        title: "Contract dispute opened",
        body: `${actor.name} opened a dispute on “${contract.title}”.`,
        href: "/admin/disputes",
      });
    } else {
      const flRows = await tx
        .select({ userId: freelancerProfiles.userId })
        .from(freelancerProfiles)
        .where(eq(freelancerProfiles.id, contract.freelancerId))
        .limit(1);
      await notifyUsers(tx, [flRows[0]?.userId], {
        title: "Contract dispute opened",
        body: `${actor.name} opened a dispute on “${contract.title}”.`,
        href: "/pro/contracts",
      });
    }
    return created;
  });

  return serializeDispute(dispute);
}

/** Role-scoped dispute listing with legacy dispute_events timeline (admin: all, owner: own workspaces, freelancer: own contracts). */
export async function listDisputes(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();

  const conditions: SQL[] = [];
  const status = (searchParams.get("status") ?? "").trim();
  if (status && status !== "all") {
    if (!["open", "resolved", "escalated"].includes(status)) throw fieldError("status", "Expected open, escalated, or resolved");
    conditions.push(eq(disputes.status, status as "open" | "resolved" | "escalated"));
  }
  const contractIdRaw = (searchParams.get("contractId") ?? "").trim();
  if (contractIdRaw) conditions.push(eq(disputes.contractId, uuidParam(contractIdRaw, "Contract")));
  const wsRaw = (searchParams.get("workspaceId") ?? "").trim();
  if (wsRaw) {
    const workspaceId = uuidParam(wsRaw, "Workspace");
    if (actor.role === "owner") await assertWorkspaceOwner(actor, workspaceId);
    conditions.push(eq(contracts.workspaceId, workspaceId));
  }

  if (actor.role === "owner") conditions.push(eq(workspaces.ownerId, actor.id));
  else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) return { items: [], meta: paginationMeta(0, page, perPage) };
    conditions.push(eq(contracts.freelancerId, actor.freelancerProfileId));
  }

  const q = searchTerm(searchParams);
  if (q) {
    const like = or(ilike(disputes.reason, `%${q}%`), ilike(contracts.title, `%${q}%`));
    if (like) conditions.push(like);
  }

  const where = and(...conditions);
  const [totalRows, rows] = await Promise.all([
    db
      .select({ value: count() })
      .from(disputes)
      .innerJoin(contracts, eq(contracts.id, disputes.contractId))
      .innerJoin(workspaces, eq(workspaces.id, contracts.workspaceId))
      .where(where),
    db
      .select({ dispute: disputes, contractTitle: contracts.title, contractWorkspaceId: contracts.workspaceId })
      .from(disputes)
      .innerJoin(contracts, eq(contracts.id, disputes.contractId))
      .innerJoin(workspaces, eq(workspaces.id, contracts.workspaceId))
      .where(where)
      .orderBy(desc(disputes.createdAt))
      .limit(perPage)
      .offset(offset),
  ]);

  const ids = rows.map((r) => r.dispute.id);
  const eventRows = ids.length
    ? await db
        .select()
        .from(disputeEvents)
        .where(inArray(disputeEvents.disputeId, ids))
        .orderBy(asc(disputeEvents.createdAt))
    : [];
  const eventsByDispute = new Map<string, ReturnType<typeof serializeDisputeEvent>[]>();
  for (const ev of eventRows) {
    const list = eventsByDispute.get(ev.disputeId) ?? [];
    list.push(serializeDisputeEvent(ev));
    eventsByDispute.set(ev.disputeId, list);
  }

  return {
    items: rows.map((r) => ({
      ...serializeDispute(r.dispute),
      workspaceId: r.contractWorkspaceId,
      contractTitle: r.contractTitle,
      events: eventsByDispute.get(r.dispute.id) ?? [],
    })),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

/* ------------------------------------------------------------------ */
/* Contracts & milestones management                                   */
/* ------------------------------------------------------------------ */

const CONTRACT_STATUSES = ["active", "completed", "disputed", "cancelled"] as const;
const PROPOSAL_STATUSES = ["sent", "shortlisted", "accepted", "declined", "withdrawn"] as const;

const directContractSchema = z.object({
  workspaceId: uuidSchema,
  freelancerId: uuidSchema,
  title: z.string().trim().min(1).max(190),
  amount: z.coerce.number().min(1).max(10_000_000),
  terms: z.string().trim().max(10000).nullable().optional(),
  milestones: z.array(milestoneInputSchema).min(1).max(20),
});

export async function createContract(actor: SessionActor, input: unknown) {
  const data = directContractSchema.parse(input);
  const workspace = await assertWorkspaceOwner(actor, data.workspaceId);
  const db = getDb();
  const freelancer = await loadApprovedFreelancer(db, data.freelancerId);
  await assertNoDuplicateActiveContract(db, workspace.id, freelancer.id, null);
  const amount = round2(data.amount);
  const inputMilestones = data.milestones.map((m) => ({ title: m.title, amount: round2(m.amount), dueDate: m.dueDate ?? null }));
  assertMilestoneTotalMatches(amount, inputMilestones);

  const result = await db.transaction(async (tx) =>
    insertContractBundle(tx, {
      actor,
      workspace,
      freelancer,
      job: null,
      title: data.title,
      amount,
      terms: data.terms ?? null,
      milestones: inputMilestones,
    }),
  );
  return {
    contract: serializeContract(result.contract, result.milestoneRows),
    grant: serializeGrant(result.grantRow),
  };
}

async function contractsWithMilestones(rows: Array<typeof contracts.$inferSelect>) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const ms = await getDb().select().from(milestones).where(inArray(milestones.contractId, ids)).orderBy(asc(milestones.createdAt));
  return rows.map((row) =>
    serializeContract(
      row,
      ms.filter((m) => m.contractId === row.id),
    ),
  );
}

export async function listContracts(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 10, maxPerPage: 50 });
  const db = getDb();
  const conditions: SQL[] = [];
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();
  const statusRaw = (searchParams.get("status") ?? "").trim();
  const freelancerIdRaw = (searchParams.get("freelancerId") ?? "").trim();

  if (actor.role === "owner") {
    if (workspaceIdRaw) {
      const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
      await assertWorkspaceOwner(actor, workspaceId);
      conditions.push(eq(contracts.workspaceId, workspaceId));
    } else {
      const owned = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, actor.id));
      if (owned.length === 0) return { items: [], meta: paginationMeta(0, page, perPage) };
      conditions.push(inArray(contracts.workspaceId, owned.map((w) => w.id)));
    }
    if (freelancerIdRaw) conditions.push(eq(contracts.freelancerId, uuidParam(freelancerIdRaw, "Freelancer")));
  } else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) return { items: [], meta: paginationMeta(0, page, perPage) };
    conditions.push(eq(contracts.freelancerId, actor.freelancerProfileId));
    if (workspaceIdRaw) conditions.push(eq(contracts.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
  } else {
    if (workspaceIdRaw) conditions.push(eq(contracts.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
    if (freelancerIdRaw) conditions.push(eq(contracts.freelancerId, uuidParam(freelancerIdRaw, "Freelancer")));
  }

  if (statusRaw) {
    if (!(CONTRACT_STATUSES as readonly string[]).includes(statusRaw)) {
      throw fieldError("status", `Expected one of: ${CONTRACT_STATUSES.join(", ")}`);
    }
    conditions.push(eq(contracts.status, statusRaw as (typeof CONTRACT_STATUSES)[number]));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(contracts.title, `%${q}%`));
  const where = and(...conditions);

  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(contracts).where(where),
    db.select().from(contracts).where(where).orderBy(desc(contracts.startedAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: await contractsWithMilestones(rows),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function getContract(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Contract");
  const db = getDb();
  const rows = await db.select().from(contracts).where(eq(contracts.id, id)).limit(1);
  const contract = rows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });

  if (actor.role === "owner") {
    await assertWorkspaceOwner(actor, contract.workspaceId);
  } else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId || contract.freelancerId !== actor.freelancerProfileId) throw forbidden();
  }

  const [hydrated] = await contractsWithMilestones([contract]);
  return hydrated;
}

const milestonePlanSchema = z.object({
  milestones: z.array(milestoneInputSchema).min(1).max(10),
});

export async function replaceContractMilestones(actor: SessionActor, contractIdRaw: string, input: unknown) {
  const data = milestonePlanSchema.parse(input);
  const contractId = uuidParam(contractIdRaw, "Contract");
  const contractRows = await getDb().select().from(contracts).where(eq(contracts.id, contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspaceOwner(actor, contract.workspaceId);
  const existing = await getDb().select().from(milestones).where(eq(milestones.contractId, contractId));
  if (existing.some((m) => m.status !== "pending")) {
    throw new AppError({ message: "Milestones can only be re-planned while every milestone is still pending.", status: 409, code: "CONFLICT" });
  }
  if (contract.status !== "active") {
    throw new AppError({ message: "Only active contracts can have milestones re-planned.", status: 409, code: "CONFLICT" });
  }
  const items = data.milestones.map((m) => ({ title: m.title, amount: round2(m.amount), dueDate: m.dueDate ?? null }));
  assertMilestoneTotalMatches(num(contract.amount), items);

  await getDb().transaction(async (tx) => {
    await tx.delete(milestones).where(eq(milestones.contractId, contract.id));
    await tx.insert(milestones).values(
      items.map((m) => ({
        contractId: contract.id,
        title: m.title,
        amount: m.amount.toFixed(2),
        status: "pending" as const,
        dueDate: m.dueDate,
        done: false,
      })),
    );
    await recordAudit(tx, actor, {
      action: "contract.milestones_replanned",
      entityType: "contract",
      entityId: contract.id,
      workspaceId: contract.workspaceId,
      summary: `Re-planned ${items.length} milestones on “${contract.title}”`,
      metadata: { milestoneCount: items.length, milestoneTotal: round2(items.reduce((s, m) => s + m.amount, 0)) },
    });
  });

  return getContract(actor, contract.id);
}

export async function listTransactions(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();
  const conditions: SQL[] = [];
  const contractIdRaw = (searchParams.get("contractId") ?? "").trim();
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();
  const typeRaw = (searchParams.get("type") ?? "").trim();
  const statusRaw = (searchParams.get("status") ?? "").trim();

  if (actor.role === "owner") {
    const owned = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, actor.id));
    if (owned.length === 0) return { items: [], meta: paginationMeta(0, page, perPage) };
    conditions.push(inArray(transactions.workspaceId, owned.map((w) => w.id)));
    if (workspaceIdRaw) {
      const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
      await assertWorkspaceOwner(actor, workspaceId);
      conditions.push(eq(transactions.workspaceId, workspaceId));
    }
  } else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) return { items: [], meta: paginationMeta(0, page, perPage) };
    const ownContracts = await db
      .select({ id: contracts.id })
      .from(contracts)
      .where(eq(contracts.freelancerId, actor.freelancerProfileId));
    if (ownContracts.length === 0) return { items: [], meta: paginationMeta(0, page, perPage) };
    conditions.push(inArray(transactions.contractId, ownContracts.map((c) => c.id)));
    if (workspaceIdRaw) conditions.push(eq(transactions.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
  } else {
    if (workspaceIdRaw) conditions.push(eq(transactions.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
  }

  if (contractIdRaw) conditions.push(eq(transactions.contractId, uuidParam(contractIdRaw, "Contract")));
  if (typeRaw && typeRaw !== "all") {
    if (typeRaw.length > 60) throw fieldError("type", "Invalid transaction type");
    conditions.push(eq(transactions.type, typeRaw));
  }
  if (statusRaw && statusRaw !== "all") {
    if (statusRaw.length > 40) throw fieldError("status", "Invalid transaction status");
    conditions.push(eq(transactions.status, statusRaw));
  }

  const where = and(...conditions);
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(transactions).where(where),
    db.select().from(transactions).where(where).orderBy(desc(transactions.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeTransaction),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

/* ------------------------------------------------------------------ */
/* Proposal review & listing                                           */
/* ------------------------------------------------------------------ */

export async function listProposals(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();
  const conditions: SQL[] = [];
  const jobIdRaw = (searchParams.get("jobId") ?? "").trim();
  const statusRaw = (searchParams.get("status") ?? "").trim();

  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) return { items: [], meta: paginationMeta(0, page, perPage) };
    conditions.push(eq(proposals.freelancerId, actor.freelancerProfileId));
    if (jobIdRaw) conditions.push(eq(proposals.jobId, uuidParam(jobIdRaw, "Job brief")));
  } else if (actor.role === "owner") {
    conditions.push(inArray(proposals.jobId, db.select({ id: jobBriefs.id }).from(jobBriefs).where(eq(jobBriefs.ownerId, actor.id))));
    if (jobIdRaw) {
      const job = await loadJob(db, jobIdRaw);
      await assertWorkspaceOwner(actor, job.workspaceId);
      conditions.push(eq(proposals.jobId, job.id));
    }
  } else if (jobIdRaw) {
    conditions.push(eq(proposals.jobId, uuidParam(jobIdRaw, "Job brief")));
  }

  if (statusRaw) {
    if (!(PROPOSAL_STATUSES as readonly string[]).includes(statusRaw)) {
      throw fieldError("status", `Expected one of: ${PROPOSAL_STATUSES.join(", ")}`);
    }
    conditions.push(eq(proposals.status, statusRaw));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(ilike(proposals.cover, `%${q}%`));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(proposals).where(where),
    db.select().from(proposals).where(where).orderBy(desc(proposals.createdAt)).limit(perPage).offset(offset),
  ]);
  return {
    items: rows.map(serializeProposal),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function listJobProposals(actor: SessionActor, jobIdRaw: string) {
  const db = getDb();
  const job = await loadJob(db, jobIdRaw);
  if (actor.role === "owner") {
    await assertWorkspaceOwner(actor, job.workspaceId);
  } else if (actor.role !== "admin") {
    throw forbidden("Only the workspace owner can review proposals for this brief.");
  }
  const rows = await db.select().from(proposals).where(eq(proposals.jobId, job.id)).orderBy(desc(proposals.createdAt));
  return rows.map(serializeProposal);
}

const proposalReviewSchema = z.object({
  status: z.enum(["shortlisted", "declined", "withdrawn"]),
});

/** Legacy PATCH /marketplace/proposals/{id}: owner shortlists/declines; owning freelancer withdraws. */
export async function updateProposalStatus(actor: SessionActor, proposalIdRaw: string, input: unknown) {
  const data = proposalReviewSchema.parse(input);
  const id = uuidParam(proposalIdRaw, "Proposal");
  const db = getDb();
  const rows = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  const proposal = rows[0];
  if (!proposal) throw new AppError({ message: "Proposal not found", status: 404, code: "NOT_FOUND" });
  const job = await loadJob(db, proposal.jobId);

  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId || proposal.freelancerId !== actor.freelancerProfileId || data.status !== "withdrawn") {
      throw forbidden("Freelancers can only withdraw their own proposals.");
    }
  } else {
    await assertWorkspaceOwner(actor, job.workspaceId);
    if (data.status === "withdrawn") {
      throw fieldError("status", "Owners cannot withdraw proposals; use shortlisted or declined.");
    }
  }
  if (job.status === "hired") {
    throw new AppError({ message: "This brief is already hired.", status: 409, code: "CONFLICT" });
  }

  const [updated] = await db
    .update(proposals)
    .set({ status: data.status, updatedAt: new Date() })
    .where(eq(proposals.id, id))
    .returning();

  const flRows = await db
    .select({ userId: freelancerProfiles.userId })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.id, proposal.freelancerId))
    .limit(1);
  if (actor.role !== "freelancer" && data.status === "shortlisted") {
    await notifyUsers(db, [flRows[0]?.userId], {
      title: "Proposal shortlisted",
      body: `Your proposal for “${job.title}” was shortlisted.`,
      href: "/pro/jobs",
    });
  } else if (actor.role !== "freelancer" && data.status === "declined") {
    await notifyUsers(db, [flRows[0]?.userId], {
      title: "Proposal declined",
      body: `The owner passed on your proposal for “${job.title}”.`,
      href: "/pro/jobs",
    });
  } else if (actor.role === "freelancer") {
    await notifyUsers(db, [job.ownerId], {
      title: "Proposal withdrawn",
      body: `${actor.name} withdrew their proposal for “${job.title}”.`,
      href: "/app/jobs",
    });
  }
  await recordAudit(db, actor, {
    action: "proposal.reviewed",
    entityType: "proposal",
    entityId: id,
    workspaceId: job.workspaceId,
    summary: `Proposal for “${job.title}” marked ${data.status}`,
    metadata: { jobId: job.id, freelancerId: proposal.freelancerId, from: proposal.status, to: data.status, byRole: actor.role },
  });
  return serializeProposal(updated);
}
