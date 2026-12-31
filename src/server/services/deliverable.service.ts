import "server-only";

import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/drizzle";
import {
  contracts,
  deliverableComments,
  deliverableVersions,
  deliverables,
  freelancerProfiles,
  workspaces,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import {
  assertWorkspaceOwner,
  forbidden,
  resolveWorkspaceId,
} from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeDeliverableComment } from "@/server/serializers";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { isMultipart, readJson, readFormData} from "@/server/http/request";
import { saveUpload, type StoredUpload } from "@/server/storage/local";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";
import { hydrateDeliverables } from "@/server/db/queries";

const DELIVERABLE_STATUSES = ["submitted", "revision", "approved"] as const;

const linkSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || /^https?:\/\//i.test(v), "Must be an http(s) URL")
  .nullable()
  .optional();

const createSchema = z.object({
  contractId: uuidSchema,
  title: z.string().trim().min(1).max(160),
  notes: z.string().trim().max(2000).nullable().optional(),
  link: linkSchema,
});

const reviseSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  link: linkSchema,
});

const reviewSchema = z.object({
  decision: z.enum(["approved", "revision"]),
  comment: z.string().trim().max(2000).nullable().optional(),
});

const commentSchema = z.object({ body: z.string().trim().min(1).max(2000) });

function isUploadedFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && "arrayBuffer" in value && "size" in value && "type" in value;
}

function clean(value: string | null | undefined) {
  return value && value.length > 0 ? value : null;
}

interface DeliverablePayload {
  fields: Record<string, unknown>;
  file: File | null;
}

async function readPayload(request: NextRequest): Promise<DeliverablePayload> {
  if (isMultipart(request)) {
    const form = await readFormData(request);
    const fields: Record<string, unknown> = {};
    for (const key of ["contractId", "title", "notes", "link"]) {
      const value = form.get(key);
      if (value !== null && typeof value === "string") fields[key] = value;
    }
    const file = form.get("file");
    return { fields, file: isUploadedFile(file) ? file : null };
  }
  const json = await readJson(request);
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new AppError({ message: "Invalid request body", status: 400, code: "BAD_REQUEST" });
  }
  return { fields: json as Record<string, unknown>, file: null };
}

async function hydrateOne(db: ReturnType<typeof getDb>, id: string) {
  const rows = await db.select().from(deliverables).where(eq(deliverables.id, id)).limit(1);
  if (!rows[0]) throw new AppError({ message: "Deliverable not found", status: 404, code: "NOT_FOUND" });
  const hydrated = await hydrateDeliverables(db, rows);
  return hydrated[0];
}

async function loadDeliverable(db: ReturnType<typeof getDb>, idRaw: string) {
  const id = uuidParam(idRaw, "Deliverable");
  const rows = await db.select().from(deliverables).where(eq(deliverables.id, id)).limit(1);
  if (!rows[0]) throw new AppError({ message: "Deliverable not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function listDeliverables(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();
  const conditions: SQL[] = [];
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();

  if (actor.role === "owner") {
    const workspaceId = await resolveWorkspaceId(actor, workspaceIdRaw);
    await assertWorkspaceOwner(actor, workspaceId);
    conditions.push(eq(deliverables.workspaceId, workspaceId));
  } else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) {
      return { items: [], meta: paginationMeta(0, page, perPage) };
    }
    conditions.push(eq(deliverables.freelancerId, actor.freelancerProfileId));
    if (workspaceIdRaw) conditions.push(eq(deliverables.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
  } else if (workspaceIdRaw) {
    conditions.push(eq(deliverables.workspaceId, uuidParam(workspaceIdRaw, "Workspace")));
  }

  const contractIdRaw = (searchParams.get("contractId") ?? "").trim();
  if (contractIdRaw) conditions.push(eq(deliverables.contractId, uuidParam(contractIdRaw, "Contract")));
  const freelancerIdRaw = (searchParams.get("freelancerId") ?? "").trim();
  if (freelancerIdRaw && actor.role !== "freelancer") {
    conditions.push(eq(deliverables.freelancerId, uuidParam(freelancerIdRaw, "Freelancer")));
  }
  const status = (searchParams.get("status") ?? "").trim();
  if (status) {
    if (!(DELIVERABLE_STATUSES as readonly string[]).includes(status)) {
      throw fieldError("status", `Expected one of: ${DELIVERABLE_STATUSES.join(", ")}`);
    }
    conditions.push(eq(deliverables.status, status as (typeof DELIVERABLE_STATUSES)[number]));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(or(ilike(deliverables.title, `%${q}%`), ilike(deliverables.notes, `%${q}%`))!);

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(deliverables).where(where),
    db
      .select()
      .from(deliverables)
      .where(where)
      .orderBy(desc(deliverables.submittedAt))
      .limit(perPage)
      .offset(offset),
  ]);
  return {
    items: await hydrateDeliverables(db, rows),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function createDeliverable(actor: SessionActor, request: NextRequest) {
  if (actor.role !== "freelancer" || !actor.freelancerProfileId) {
    throw forbidden("Only freelancers can submit deliverables.");
  }
  const payload = await readPayload(request);
  const data = createSchema.parse(payload.fields);
  const db = getDb();

  const contractRows = await db.select().from(contracts).where(eq(contracts.id, data.contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  if (contract.freelancerId !== actor.freelancerProfileId) {
    throw forbidden("You can only submit deliverables for your own contracts.");
  }
  if (contract.status !== "active") {
    throw new AppError({ message: "This contract is no longer active.", status: 409, code: "CONFLICT" });
  }
  if (!payload.file && !clean(data.link)) {
    throw fieldError("file", "Attach a file or add a link to your deliverable.");
  }

  let stored: StoredUpload | null = null;
  if (payload.file) stored = await saveUpload(payload.file, "deliverables");

  const deliverableId = await db.transaction(async (tx) => {
    const now = new Date();
    const [created] = await tx
      .insert(deliverables)
      .values({
        contractId: contract.id,
        workspaceId: contract.workspaceId,
        freelancerId: contract.freelancerId,
        title: data.title,
        notes: clean(data.notes),
        status: "submitted",
        submittedAt: now,
        currentVersion: 1,
      })
      .returning();
    await tx.insert(deliverableVersions).values({
      deliverableId: created.id,
      version: 1,
      notes: clean(data.notes),
      filePath: stored?.path ?? null,
      link: clean(data.link),
    });

    const wsRows = await tx.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, contract.workspaceId)).limit(1);
    await notifyUsers(tx, [wsRows[0]?.ownerId], {
      title: "Deliverable submitted",
      body: `${actor.name} submitted “${data.title}”.`,
      href: "/app/approvals",
    });
    await recordAudit(tx, actor, {
      action: "deliverable.submitted",
      entityType: "deliverable",
      entityId: created.id,
      workspaceId: contract.workspaceId,
      summary: `Submitted deliverable “${data.title}”`,
      metadata: { contractId: contract.id, version: 1, hasFile: Boolean(stored), hasLink: Boolean(clean(data.link)) },
    });
    return created.id;
  });

  return hydrateOne(db, deliverableId);
}

export async function reviseDeliverable(actor: SessionActor, idRaw: string, request: NextRequest) {
  if (actor.role !== "freelancer" || !actor.freelancerProfileId) {
    throw forbidden("Only freelancers can revise deliverables.");
  }
  const payload = await readPayload(request);
  const data = reviseSchema.parse(payload.fields);
  if (!payload.file && data.title === undefined && data.notes === undefined && (data.link === undefined || data.link === null || data.link === "")) {
    throw fieldError("notes", "Provide a note, link, or file for the revision");
  }
  const db = getDb();
  const deliverable = await loadDeliverable(db, idRaw);
  if (deliverable.freelancerId !== actor.freelancerProfileId) {
    throw forbidden("You can only revise your own deliverables.");
  }
  const contractRows = await db.select().from(contracts).where(eq(contracts.id, deliverable.contractId)).limit(1);
  const contract = contractRows[0];
  if (!contract) throw new AppError({ message: "Contract not found", status: 404, code: "NOT_FOUND" });
  if (contract.status !== "active") {
    throw new AppError({ message: "This contract is no longer active.", status: 409, code: "CONFLICT" });
  }
  if (deliverable.status === "approved") {
    throw new AppError({ message: "This deliverable was already approved.", status: 409, code: "CONFLICT" });
  }

  let stored: StoredUpload | null = null;
  if (payload.file) stored = await saveUpload(payload.file, "deliverables");

  await db.transaction(async (tx) => {
    // Row lock serializes concurrent revisions so version numbers and (deliverable_id, version) unique index stay consistent.
    const lockedRows = await tx.select().from(deliverables).where(eq(deliverables.id, deliverable.id)).for("update");
    const locked = lockedRows[0];
    if (!locked) throw new AppError({ message: "Deliverable not found", status: 404, code: "NOT_FOUND" });
    if (locked.status === "approved") {
      throw new AppError({ message: "This deliverable was already approved.", status: 409, code: "CONFLICT" });
    }
    const previousRows = await tx
      .select()
      .from(deliverableVersions)
      .where(eq(deliverableVersions.deliverableId, locked.id))
      .orderBy(desc(deliverableVersions.version))
      .limit(1);
    const previous = previousRows[0];
    const nextVersion = locked.currentVersion + 1;
    const nextTitle = data.title ?? locked.title;
    const nextNotes = data.notes !== undefined ? clean(data.notes) : locked.notes;
    const nextFilePath = stored?.path ?? previous?.filePath ?? null;
    const nextLink = data.link !== undefined ? clean(data.link) : (previous?.link ?? null);
    if (!nextFilePath && !nextLink) {
      throw fieldError("link", "Attach a file or add a link to your deliverable.");
    }

    const now = new Date();
    await tx
      .update(deliverables)
      .set({
        title: nextTitle,
        notes: nextNotes,
        status: "submitted",
        submittedAt: now,
        currentVersion: nextVersion,
        updatedAt: now,
      })
      .where(eq(deliverables.id, deliverable.id));
    await tx.insert(deliverableVersions).values({
      deliverableId: deliverable.id,
      version: nextVersion,
      notes: nextNotes,
      filePath: nextFilePath,
      link: nextLink,
    });
    const wsRows = await tx.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, deliverable.workspaceId)).limit(1);
    await notifyUsers(tx, [wsRows[0]?.ownerId], {
      title: "Deliverable revised",
      body: `${actor.name} submitted v${nextVersion} of “${nextTitle}”.`,
      href: "/app/approvals",
    });
    await recordAudit(tx, actor, {
      action: "deliverable.revised",
      entityType: "deliverable",
      entityId: deliverable.id,
      workspaceId: deliverable.workspaceId,
      summary: `Submitted v${nextVersion} of “${nextTitle}”`,
      metadata: { contractId: deliverable.contractId, version: nextVersion, from: locked.status, to: "submitted" },
    });
  });

  return hydrateOne(db, deliverable.id);
}

export async function reviewDeliverable(actor: SessionActor, idRaw: string, input: unknown) {
  const data = reviewSchema.parse(input);
  const db = getDb();
  const deliverable = await loadDeliverable(db, idRaw);
  await assertWorkspaceOwner(actor, deliverable.workspaceId);
  if (deliverable.status !== "submitted") {
    throw new AppError({ message: "Only submitted deliverables can be reviewed.", status: 409, code: "CONFLICT" });
  }

  await db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .update(deliverables)
      .set({ status: data.decision === "approved" ? "approved" : "revision", updatedAt: now })
      .where(eq(deliverables.id, deliverable.id));
    const comment = clean(data.comment);
    if (comment) {
      await tx.insert(deliverableComments).values({ deliverableId: deliverable.id, userId: actor.id, body: comment });
    }
    const flRows = await tx
      .select({ userId: freelancerProfiles.userId })
      .from(freelancerProfiles)
      .where(eq(freelancerProfiles.id, deliverable.freelancerId))
      .limit(1);
    await notifyUsers(tx, [flRows[0]?.userId], {
      title: data.decision === "approved" ? "Deliverable approved" : "Revision requested",
      body: comment ? `${deliverable.title}: ${comment}` : `“${deliverable.title}” was marked ${data.decision === "approved" ? "approved" : "needs revision"}.`,
      href: "/pro/deliverables",
    });
    await recordAudit(tx, actor, {
      action: data.decision === "approved" ? "deliverable.approved" : "deliverable.revision_requested",
      entityType: "deliverable",
      entityId: deliverable.id,
      workspaceId: deliverable.workspaceId,
      summary: `Deliverable review ${data.decision} on “${deliverable.title}”`,
      metadata: { contractId: deliverable.contractId, decision: data.decision, comment, version: deliverable.currentVersion },
    });
  });

  return hydrateOne(db, deliverable.id);
}

export async function commentDeliverable(actor: SessionActor, idRaw: string, input: unknown) {
  const { body } = commentSchema.parse(input);
  const db = getDb();
  const deliverable = await loadDeliverable(db, idRaw);
  const wsRows = await db.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, deliverable.workspaceId)).limit(1);
  const ownerId = wsRows[0]?.ownerId ?? null;
  const isOwner = actor.role === "owner" && ownerId === actor.id;
  const isFreelancer = actor.role === "freelancer" && actor.freelancerProfileId === deliverable.freelancerId;
  if (!isOwner && !isFreelancer) throw forbidden();

  const [created] = await db
    .insert(deliverableComments)
    .values({ deliverableId: deliverable.id, userId: actor.id, body })
    .returning();
  await recordAudit(db, actor, {
    action: "deliverable.commented",
    entityType: "deliverable",
    entityId: deliverable.id,
    workspaceId: deliverable.workspaceId,
    summary: `Comment added on “${deliverable.title}”`,
    metadata: { contractId: deliverable.contractId, commentId: created.id },
  });

  if (isFreelancer) {
    await notifyUsers(db, [ownerId], {
      title: "New comment on deliverable",
      body: `${actor.name} commented on “${deliverable.title}”.`,
      href: "/app/approvals",
    });
  } else {
    const flRows = await db
      .select({ userId: freelancerProfiles.userId })
      .from(freelancerProfiles)
      .where(eq(freelancerProfiles.id, deliverable.freelancerId))
      .limit(1);
    await notifyUsers(db, [flRows[0]?.userId], {
      title: "New comment on deliverable",
      body: `${actor.name} commented on “${deliverable.title}”.`,
      href: "/pro/deliverables",
    });
  }

  return serializeDeliverableComment(created);
}

