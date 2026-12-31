import "server-only";

import { and, asc, count, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { approvals, calendarItems, creatives } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspaceAccess, assertWorkspaceOwner, assertWorkspacePermission, resolveWorkspaceId } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeApproval, serializeCalendarItem } from "@/server/serializers";
import { dateOnlySchema, fieldError, timeOnlySchema, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination, searchTerm } from "@/server/http/pagination";
import { notifyUsers } from "@/server/notifications";
import { recordAudit } from "@/server/audit";

const CHANNELS = ["instagram", "facebook", "tiktok"] as const;
const KINDS = ["organic", "ad"] as const;
const ITEM_STATUSES = ["draft", "scheduled", "published", "pending_approval", "failed", "cancelled"] as const;

const calendarCreateSchema = z.object({
  workspaceId: uuidSchema,
  date: dateOnlySchema,
  time: timeOnlySchema,
  channel: z.enum(CHANNELS),
  kind: z.enum(KINDS).default("organic"),
  title: z.string().trim().min(1).max(160),
  caption: z.string().trim().max(2000).nullable().optional(),
  creativeId: uuidSchema.nullable().optional(),
  status: z.enum(["draft", "scheduled"]).optional(),
});

const calendarPatchSchema = z
  .object({
    date: dateOnlySchema.optional(),
    time: timeOnlySchema.optional(),
    channel: z.enum(CHANNELS).optional(),
    kind: z.enum(KINDS).optional(),
    title: z.string().trim().min(1).max(160).optional(),
    caption: z.string().trim().max(2000).nullable().optional(),
    creativeId: uuidSchema.nullable().optional(),
    status: z.enum(["draft", "scheduled", "published"]).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

async function assertCreativeInWorkspace(workspaceId: string, creativeId: string | null | undefined) {
  if (!creativeId) return;
  const db = getDb();
  const rows = await db.select({ workspaceId: creatives.workspaceId }).from(creatives).where(eq(creatives.id, creativeId)).limit(1);
  if (!rows[0] || rows[0].workspaceId !== workspaceId) {
    throw new AppError({
      message: "Creative not found in this workspace.",
      status: 422,
      code: "VALIDATION_ERROR",
      errors: { creativeId: ["Creative not found in this workspace."] },
    });
  }
}

export async function listCalendar(actor: SessionActor, searchParams: URLSearchParams) {
  const workspaceId = await resolveWorkspaceId(actor, searchParams.get("workspaceId"));
  await assertWorkspaceAccess(actor, workspaceId);

  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const conditions: SQL[] = [eq(calendarItems.workspaceId, workspaceId)];

  const from = (searchParams.get("from") ?? "").trim();
  if (from) {
    if (!dateOnlySchema.safeParse(from).success) throw fieldError("from", "Expected YYYY-MM-DD");
    conditions.push(gte(calendarItems.date, from));
  }
  const to = (searchParams.get("to") ?? "").trim();
  if (to) {
    if (!dateOnlySchema.safeParse(to).success) throw fieldError("to", "Expected YYYY-MM-DD");
    conditions.push(lte(calendarItems.date, to));
  }
  if (from && to && from > to) throw fieldError("from", "The start date must be before the end date");
  const channel = searchParams.get("channel");
  if (channel) {
    if (!(CHANNELS as readonly string[]).includes(channel)) throw fieldError("channel", "Unknown channel");
    conditions.push(eq(calendarItems.channel, channel as (typeof CHANNELS)[number]));
  }
  const kind = searchParams.get("kind");
  if (kind) {
    if (!(KINDS as readonly string[]).includes(kind)) throw fieldError("kind", "Expected organic or ad");
    conditions.push(eq(calendarItems.kind, kind as (typeof KINDS)[number]));
  }
  const status = searchParams.get("status");
  if (status) {
    if (!(ITEM_STATUSES as readonly string[]).includes(status)) throw fieldError("status", "Unknown calendar status");
    conditions.push(eq(calendarItems.status, status as (typeof ITEM_STATUSES)[number]));
  }
  const q = searchTerm(searchParams);
  if (q) conditions.push(or(ilike(calendarItems.title, `%${q}%`), ilike(calendarItems.caption, `%${q}%`))!);

  const where = and(...conditions);
  const db = getDb();
  const [totalRows, rows] = await Promise.all([
    db.select({ value: count() }).from(calendarItems).where(where),
    db
      .select()
      .from(calendarItems)
      .where(where)
      .orderBy(asc(calendarItems.date), asc(calendarItems.time), asc(calendarItems.createdAt))
      .limit(perPage)
      .offset(offset),
  ]);
  return {
    items: rows.map(serializeCalendarItem),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
  };
}

export async function createCalendarItem(actor: SessionActor, input: unknown) {
  const data = calendarCreateSchema.parse(input);
  const db = getDb();

  if (actor.role === "owner") {
    const workspace = await assertWorkspaceOwner(actor, data.workspaceId);
    await assertCreativeInWorkspace(data.workspaceId, data.creativeId);
    const [created] = await db
      .insert(calendarItems)
      .values({
        workspaceId: data.workspaceId,
        creativeId: data.creativeId ?? null,
        date: data.date,
        time: data.time,
        timezone: workspace.timezone ?? "UTC",
        channel: data.channel,
        kind: data.kind,
        title: data.title,
        caption: data.caption ?? null,
        status: data.status === "draft" ? "draft" : "scheduled",
        lastError: null,
        createdBy: actor.id,
      })
      .returning();
    await recordAudit(db, actor, {
      action: "calendar.created",
      entityType: "calendar_item",
      entityId: created.id,
      workspaceId: created.workspaceId,
      summary: created.title,
      metadata: { status: created.status },
    });
    return { item: serializeCalendarItem(created), approval: null };
  }

  const access = await assertWorkspacePermission(actor, data.workspaceId, "schedule_posts");
  const workspace = access.workspace;
  await assertCreativeInWorkspace(data.workspaceId, data.creativeId);

  const result = await db.transaction(async (tx) => {
    const [item] = await tx
      .insert(calendarItems)
      .values({
        workspaceId: data.workspaceId,
        creativeId: data.creativeId ?? null,
        date: data.date,
        time: data.time,
        timezone: workspace.timezone ?? "UTC",
        channel: data.channel,
        kind: data.kind,
        title: data.title,
        caption: data.caption ?? null,
        status: "pending_approval",
        lastError: null,
        createdBy: actor.id,
      })
      .returning();
    const [approval] = await tx
      .insert(approvals)
      .values({
        workspaceId: data.workspaceId,
        freelancerId: actor.freelancerProfileId,
        createdById: actor.id,
        type: "schedule_post",
        title: `Schedule post: ${data.title}`,
        summary: `${data.channel} · ${data.date} ${data.time}`,
        afterPayload: {
          workspaceId: data.workspaceId,
          creativeId: data.creativeId ?? null,
          date: data.date,
          time: data.time,
          channel: data.channel,
          kind: data.kind,
          title: data.title,
          caption: data.caption ?? null,
          status: "scheduled",
        },
        payload: { itemId: item.id, date: data.date, time: data.time, channel: data.channel },
        status: "pending",
      })
      .returning();
    await notifyUsers(tx, [workspace.ownerId], {
      title: "Scheduled post needs approval",
      body: `${actor.name} wants to schedule “${data.title}” on ${data.channel} (${data.date}).`,
      href: "/app/approvals",
    });
    return { item, approval };
  });

  return { item: serializeCalendarItem(result.item), approval: serializeApproval(result.approval) };
}

async function loadItem(db: ReturnType<typeof getDb>, idRaw: string) {
  const id = uuidParam(idRaw, "Calendar item");
  const rows = await db.select().from(calendarItems).where(eq(calendarItems.id, id)).limit(1);
  if (!rows[0]) throw new AppError({ message: "Calendar item not found", status: 404, code: "NOT_FOUND" });
  return rows[0];
}

export async function updateCalendarItem(actor: SessionActor, idRaw: string, input: unknown) {
  const data = calendarPatchSchema.parse(input);
  const db = getDb();
  const item = await loadItem(db, idRaw);
  await assertWorkspaceOwner(actor, item.workspaceId);
  if (data.creativeId !== undefined) await assertCreativeInWorkspace(item.workspaceId, data.creativeId);

  const now = new Date();
  const patch: Partial<typeof calendarItems.$inferInsert> = { updatedAt: now };
  if (data.date !== undefined) patch.date = data.date;
  if (data.time !== undefined) patch.time = data.time;
  if (data.channel !== undefined) patch.channel = data.channel;
  if (data.kind !== undefined) patch.kind = data.kind;
  if (data.title !== undefined) patch.title = data.title;
  if (data.caption !== undefined) patch.caption = data.caption || null;
  if (data.creativeId !== undefined) patch.creativeId = data.creativeId;
  if (data.status !== undefined) {
    patch.status = data.status;
    if (data.status === "published") patch.publishedAt = now;
    else patch.publishedAt = null;
    patch.lastError = null;
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(calendarItems).set(patch).where(eq(calendarItems.id, item.id)).returning();
    // An owner publishing a pending item directly resolves its approval request.
    if (data.status === "scheduled" || data.status === "published") {
      await tx
        .update(approvals)
        .set({ status: "approved", decidedById: actor.id, decidedAt: now, updatedAt: now })
        .where(
          and(
            eq(approvals.workspaceId, item.workspaceId),
            eq(approvals.type, "schedule_post"),
            eq(approvals.status, "pending"),
            sql`${approvals.payload}->>'itemId' = ${item.id}`,
          ),
        );
    }
    return row;
  });
  return serializeCalendarItem(updated);
}

export async function cancelCalendarItem(actor: SessionActor, idRaw: string) {
  const db = getDb();
  const item = await loadItem(db, idRaw);
  await assertWorkspaceOwner(actor, item.workspaceId);
  if (item.status === "published") {
    throw new AppError({
      message: "Published items cannot be cancelled.",
      status: 409,
      code: "CONFLICT",
    });
  }
  if (item.status === "cancelled") return serializeCalendarItem(item);

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(calendarItems)
      .set({ status: "cancelled", updatedAt: now })
      .where(eq(calendarItems.id, item.id))
      .returning();
    // Reject any pending schedule approval for this item so it cannot later be approved onto a cancelled post.
    await tx
      .update(approvals)
      .set({ status: "rejected", decidedById: actor.id, decidedAt: now, updatedAt: now })
      .where(
        and(
          eq(approvals.workspaceId, item.workspaceId),
          eq(approvals.type, "schedule_post"),
          eq(approvals.status, "pending"),
          sql`${approvals.payload}->>'itemId' = ${item.id}`,
        ),
      );
    await recordAudit(tx, actor, {
      action: "calendar.cancelled",
      entityType: "calendar_item",
      entityId: item.id,
      workspaceId: item.workspaceId,
      summary: item.title,
      metadata: { previousStatus: item.status },
    });
    return row;
  });
  return serializeCalendarItem(updated);
}

export async function deleteCalendarItem(actor: SessionActor, idRaw: string) {
  const db = getDb();
  const item = await loadItem(db, idRaw);
  await assertWorkspaceOwner(actor, item.workspaceId);
  await db.transaction(async (tx) => {
    await tx
      .update(approvals)
      .set({ status: "rejected", updatedAt: new Date() })
      .where(
        and(
          eq(approvals.workspaceId, item.workspaceId),
          eq(approvals.type, "schedule_post"),
          eq(approvals.status, "pending"),
          sql`${approvals.payload}->>'itemId' = ${item.id}`,
        ),
      );
    await tx.delete(calendarItems).where(eq(calendarItems.id, item.id));
  });
  return { ok: true };
}
