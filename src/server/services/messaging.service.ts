import "server-only";

import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { NextRequest } from "next/server";
import { getDb } from "@/server/db/drizzle";
import {
  contracts,
  directMessages,
  freelancerProfiles,
  grants,
  invitations,
  jobBriefs,
  notifications,
  proposals,
  threadParticipants,
  threads,
  users,
  workspaces,
} from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { forbidden } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import {
  serializeDirectMessage,
  serializeNotification,
  serializeThread,
} from "@/server/serializers";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { paginationMeta, parsePagination } from "@/server/http/pagination";
import { isMultipart, readJson, readFormData} from "@/server/http/request";
import { saveUpload } from "@/server/storage/local";
import { notifyUsers } from "@/server/notifications";
import { loadThreadsForParticipant } from "@/server/db/queries";

function isUploadedFile(value: unknown): value is File {
  return typeof value === "object" && value !== null && "arrayBuffer" in value && "size" in value && "type" in value;
}

function messagesHref(role: string) {
  return role === "owner" ? "/app/messages" : "/pro/messages";
}

/* ------------------------------------------------------------------ */
/* Messaging                                                           */
/* ------------------------------------------------------------------ */

export async function listThreads(actor: SessionActor) {
  return loadThreadsForParticipant(getDb(), actor.id);
}

async function ownerMayMessageFreelancer(ownerId: string, freelancerProfileId: string) {
  const db = getDb();
  const profileRows = await db
    .select({ vetting: freelancerProfiles.vetting })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.id, freelancerProfileId))
    .limit(1);
  const profile = profileRows[0];
  if (!profile) return false;
  if (profile.vetting === "approved") return true;

  const [grantRows, contractRows, inviteRows, proposalRows] = await Promise.all([
    db
      .select({ id: grants.id })
      .from(grants)
      .innerJoin(workspaces, eq(workspaces.id, grants.workspaceId))
      .where(and(eq(grants.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: contracts.id })
      .from(contracts)
      .innerJoin(workspaces, eq(workspaces.id, contracts.workspaceId))
      .where(and(eq(contracts.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: invitations.id })
      .from(invitations)
      .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
      .where(and(eq(invitations.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: proposals.id })
      .from(proposals)
      .innerJoin(jobBriefs, eq(jobBriefs.id, proposals.jobId))
      .where(and(eq(proposals.freelancerId, freelancerProfileId), eq(jobBriefs.ownerId, ownerId)))
      .limit(1),
  ]);
  return Boolean(grantRows[0] || contractRows[0] || inviteRows[0] || proposalRows[0]);
}

async function freelancerMayMessageOwner(freelancerProfileId: string, ownerId: string) {
  const db = getDb();
  const [grantRows, contractRows, inviteRows, proposalRows] = await Promise.all([
    db
      .select({ id: grants.id })
      .from(grants)
      .innerJoin(workspaces, eq(workspaces.id, grants.workspaceId))
      .where(and(eq(grants.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: contracts.id })
      .from(contracts)
      .innerJoin(workspaces, eq(workspaces.id, contracts.workspaceId))
      .where(and(eq(contracts.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: invitations.id })
      .from(invitations)
      .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
      .where(and(eq(invitations.freelancerId, freelancerProfileId), eq(workspaces.ownerId, ownerId)))
      .limit(1),
    db
      .select({ id: proposals.id })
      .from(proposals)
      .innerJoin(jobBriefs, eq(jobBriefs.id, proposals.jobId))
      .where(and(eq(proposals.freelancerId, freelancerProfileId), eq(jobBriefs.ownerId, ownerId)))
      .limit(1),
  ]);
  return Boolean(grantRows[0] || contractRows[0] || inviteRows[0] || proposalRows[0]);
}

const createThreadSchema = z
  .object({
    participantId: uuidSchema.optional(),
    recipientId: uuidSchema.optional(),
    workspaceId: uuidSchema.nullable().optional(),
    jobId: uuidSchema.nullable().optional(),
    body: z.string().trim().max(10000).optional().nullable(),
  })
  .refine((d) => Boolean(d.participantId || d.recipientId), { message: "participantId is required", path: ["participantId"] });

function threadBody(raw: string | null | undefined) {
  return (raw ?? "").trim();
}

export async function createThread(actor: SessionActor, input: unknown) {
  const data = createThreadSchema.parse(input);
  const targetUserId = (data.participantId ?? data.recipientId)!;
  if (targetUserId === actor.id) throw fieldError("participantId", "You can't start a thread with yourself.");
  if (actor.role === "admin") throw forbidden("Admins don't have direct message threads.");
  const db = getDb();

  const targetRows = await db.select().from(users).where(eq(users.id, targetUserId)).limit(1);
  const target = targetRows[0];
  if (!target) throw new AppError({ message: "User not found", status: 404, code: "NOT_FOUND" });
  if (target.role === "admin" || target.status === "suspended") {
    throw forbidden("Direct messages are between workspace owners and freelancers.");
  }

  if (actor.role === "owner") {
    if (target.role !== "freelancer" || !target.freelancerProfileId) {
      throw forbidden("Direct messages are between workspace owners and freelancers.");
    }
    const allowed = await ownerMayMessageFreelancer(actor.id, target.freelancerProfileId);
    if (!allowed) throw forbidden("You can only message freelancers on Rawijli you already work with.");
  } else if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) throw forbidden();
    if (target.role !== "owner") {
      throw forbidden("Direct messages are between workspace owners and freelancers.");
    }
    const allowed = await freelancerMayMessageOwner(actor.freelancerProfileId, target.id);
    if (!allowed) throw forbidden("You can only message owners whose workspace you work in.");
  }

  let workspaceId: string | null = null;
  if (data.workspaceId) {
    const wsRows = await db.select().from(workspaces).where(eq(workspaces.id, data.workspaceId)).limit(1);
    const workspace = wsRows[0];
    if (!workspace) throw fieldError("workspaceId", "Workspace not found");
    const ownerId = actor.role === "owner" ? actor.id : target.id;
    if (workspace.ownerId !== ownerId) throw fieldError("workspaceId", "Workspace does not belong to this conversation.");
    workspaceId = workspace.id;
  }

  const pair = [actor.id, target.id].sort();
  const existingRows = await db
    .select()
    .from(threads)
    .where(
      and(
        sql`${threads.participants} @> ${JSON.stringify([actor.id, target.id])}::jsonb`,
        sql`jsonb_array_length(${threads.participants}) = 2`,
      ),
    )
    .orderBy(asc(threads.createdAt))
    .limit(1);

  let thread = existingRows[0] ?? null;
  let created = false;
  if (!thread) {
    const [inserted] = await db
      .insert(threads)
      .values({ workspaceId, jobId: data.jobId ?? null, participants: pair, lastMessage: null })
      .returning();
    thread = inserted;
    created = true;
  } else if (data.jobId && !thread.jobId) {
    const [updatedJob] = await db
      .update(threads)
      .set({ jobId: data.jobId })
      .where(eq(threads.id, thread.id))
      .returning();
    if (updatedJob) thread = updatedJob;
  }

  // Mirror legacy thread_participants pivot (used for participant last_read_at timestamps).
  await db
    .insert(threadParticipants)
    .values(pair.map((userId) => ({ threadId: thread.id, userId })))
    .onConflictDoNothing({ target: [threadParticipants.threadId, threadParticipants.userId] });

  const body = threadBody(data.body);
  if (body) {
    const now = new Date();
    await db.insert(directMessages).values({ threadId: thread.id, fromId: actor.id, body });
    const [updated] = await db
      .update(threads)
      .set({
        lastMessage: body.slice(0, 240),
        updatedAt: now,
        workspaceId: thread.workspaceId ?? workspaceId,
      })
      .where(eq(threads.id, thread.id))
      .returning();
    thread = updated;
    await notifyUsers(db, [target.id], {
      title: `${actor.name} sent you a message`,
      body: body.slice(0, 140),
      href: messagesHref(target.role),
    });
  }

  return { thread: serializeThread(thread), created };
}

async function loadThreadForParticipant(actor: SessionActor, threadIdRaw: string) {
  const threadId = uuidParam(threadIdRaw, "Thread");
  const db = getDb();
  const rows = await db.select().from(threads).where(eq(threads.id, threadId)).limit(1);
  const thread = rows[0];
  if (!thread) throw new AppError({ message: "Thread not found", status: 404, code: "NOT_FOUND" });
  if (!Array.isArray(thread.participants) || !thread.participants.includes(actor.id)) {
    throw forbidden("You are not a participant in this thread.");
  }
  return { db, thread };
}

export async function listMessages(actor: SessionActor, threadIdRaw: string) {
  const { thread } = await loadThreadForParticipant(actor, threadIdRaw);
  const rows = await getDb()
    .select()
    .from(directMessages)
    .where(eq(directMessages.threadId, thread.id))
    .orderBy(asc(directMessages.createdAt));
  return rows.map(serializeDirectMessage);
}

export async function markThreadRead(actor: SessionActor, threadIdRaw: string) {
  const { db, thread } = await loadThreadForParticipant(actor, threadIdRaw);
  const now = new Date();
  await db
    .update(directMessages)
    .set({ readAt: now })
    .where(and(eq(directMessages.threadId, thread.id), ne(directMessages.fromId, actor.id), isNull(directMessages.readAt)));
  await db
    .insert(threadParticipants)
    .values({ threadId: thread.id, userId: actor.id, lastReadAt: now })
    .onConflictDoUpdate({
      target: [threadParticipants.threadId, threadParticipants.userId],
      set: { lastReadAt: now },
    });
  return { read: true };
}

export async function sendMessage(actor: SessionActor, threadIdRaw: string, request: NextRequest) {
  const { db, thread } = await loadThreadForParticipant(actor, threadIdRaw);
  let body = "";
  let file: File | null = null;

  if (isMultipart(request)) {
    const form = await readFormData(request);
    const rawBody = form.get("body");
    body = typeof rawBody === "string" ? rawBody.trim() : "";
    const rawFile = form.get("file");
    if (isUploadedFile(rawFile)) file = rawFile;
    if (body.length > 10000) throw fieldError("body", "Message is too long.");
  } else {
    const json = await readJson(request);
    const parsed = z.object({ body: z.string().max(10000).optional().nullable() }).parse(json);
    body = (parsed.body ?? "").trim();
  }

  // Legacy MessageController::send validates body max:10000 (multipart also capped at 10000).
  if (!body && !file) throw fieldError("body", "Write a message or attach a file.");
  if (body.length > 10000) throw fieldError("body", "Message is too long.");

  let attachmentPath: string | null = null;
  let attachmentLabel: string | null = null;
  if (file) {
    const stored = await saveUpload(file, "messages");
    attachmentPath = stored.path;
    attachmentLabel = stored.originalName;
  }

  const now = new Date();
  const created = await db.transaction(async (tx) => {
    const [message] = await tx
      .insert(directMessages)
      .values({ threadId: thread.id, fromId: actor.id, body: body || "Attachment", attachmentPath })
      .returning();
    const preview = body || (attachmentLabel ? `Attachment: ${attachmentLabel}` : "Attachment");
    await tx
      .update(threads)
      .set({ lastMessage: preview.slice(0, 240), updatedAt: now })
      .where(eq(threads.id, thread.id));

    const others = (thread.participants ?? []).filter((id) => id !== actor.id);
    if (others.length > 0) {
      const recipients = await tx.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, others));
      for (const recipient of recipients) {
        await notifyUsers(tx, [recipient.id], {
          title: `${actor.name} sent you a message`,
          body: body ? body.slice(0, 140) : "Sent an attachment.",
          href: messagesHref(recipient.role),
        });
      }
    }
    return message;
  });

  return serializeDirectMessage(created);
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export async function listNotifications(actor: SessionActor, searchParams: URLSearchParams) {
  const { page, perPage, offset } = parsePagination(searchParams, { defaultPerPage: 20, maxPerPage: 100 });
  const db = getDb();
  const unreadParam = (searchParams.get("unread") ?? "").trim().toLowerCase();
  const conditions = [eq(notifications.userId, actor.id)];
  if (unreadParam === "true" || unreadParam === "1") conditions.push(eq(notifications.read, false));
  if (unreadParam === "false" || unreadParam === "0") conditions.push(eq(notifications.read, true));
  const where = and(...conditions);

  const [totalRows, rows, unreadRows] = await Promise.all([
    db.select({ value: count() }).from(notifications).where(where),
    db
      .select()
      .from(notifications)
      .where(where)
      .orderBy(desc(notifications.createdAt))
      .limit(perPage)
      .offset(offset),
    db
      .select({ value: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, actor.id), eq(notifications.read, false))),
  ]);
  return {
    items: rows.map(serializeNotification),
    meta: paginationMeta(Number(totalRows[0]?.value ?? 0), page, perPage),
    unreadCount: Number(unreadRows[0]?.value ?? 0),
  };
}

export async function markNotificationRead(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Notification");
  const db = getDb();
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, actor.id)))
    .limit(1);
  if (!rows[0]) throw new AppError({ message: "Notification not found", status: 404, code: "NOT_FOUND" });
  if (rows[0].read) return serializeNotification(rows[0]);
  const [updated] = await db.update(notifications).set({ read: true, readAt: new Date() }).where(eq(notifications.id, id)).returning();
  return serializeNotification(updated);
}

export async function markAllNotificationsRead(actor: SessionActor) {
  const db = getDb();
  const updated = await db
    .update(notifications)
    .set({ read: true, readAt: new Date() })
    .where(and(eq(notifications.userId, actor.id), eq(notifications.read, false)))
    .returning({ id: notifications.id });
  return { ok: true, updated: updated.length };
}
