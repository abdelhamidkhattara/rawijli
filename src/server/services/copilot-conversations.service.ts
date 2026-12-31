import "server-only";

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { chatMessages, copilotConversations } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspacePermission } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeChatMessage } from "@/server/serializers";
import { uuidParam, uuidSchema } from "@/server/http/validate";
import { createMarketingAI } from "@/server/ai/registry";

type ConversationRow = typeof copilotConversations.$inferSelect;

function serializeConversation(row: ConversationRow, messageCount = 0) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    title: row.title,
    messageCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadOwnedConversation(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Chat");
  const db = getDb();
  const rows = await db.select().from(copilotConversations).where(eq(copilotConversations.id, id)).limit(1);
  const row = rows[0];
  // 404 (not 403) for another user's chat so conversation existence is never leaked.
  if (!row || row.userId !== actor.id) {
    throw new AppError({ message: "Chat not found", status: 404, code: "NOT_FOUND" });
  }
  await assertWorkspacePermission(actor, row.workspaceId, "view_analytics");
  return row;
}

/** Lists caller's Copilot chats in a workspace plus legacy (pre-session) history count and active AI driver. */
export async function listCopilotConversations(actor: SessionActor, searchParams: URLSearchParams) {
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();
  if (!workspaceIdRaw) throw new AppError({ message: "workspaceId is required", status: 422, code: "VALIDATION_ERROR" });
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  await assertWorkspacePermission(actor, workspaceId, "view_analytics");

  const db = getDb();
  const rows = await db
    .select()
    .from(copilotConversations)
    .where(and(eq(copilotConversations.workspaceId, workspaceId), eq(copilotConversations.userId, actor.id)))
    .orderBy(desc(copilotConversations.updatedAt))
    .limit(100);

  const ids = rows.map((r) => r.id);
  const countRows = ids.length
    ? await db
        .select({ conversationId: chatMessages.conversationId, count: sql<number>`count(*)::int` })
        .from(chatMessages)
        .where(and(eq(chatMessages.workspaceId, workspaceId), eq(chatMessages.userId, actor.id), inArray(chatMessages.conversationId, ids)))
        .groupBy(chatMessages.conversationId)
    : [];
  const countMap = new Map(countRows.map((r) => [r.conversationId, Number(r.count)]));

  const legacyRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(chatMessages)
    .where(and(eq(chatMessages.workspaceId, workspaceId), eq(chatMessages.userId, actor.id), isNull(chatMessages.conversationId)));
  const legacyCount = Number(legacyRows[0]?.count ?? 0);

  return {
    conversations: rows.map((r) => serializeConversation(r, countMap.get(r.id) ?? 0)),
    legacyCount,
    provider: createMarketingAI().driver as "sandbox" | "deepseek",
  };
}

/** Fetches one chat (strictly owned by caller) and its messages in chronological order. */
export async function getCopilotConversation(actor: SessionActor, idRaw: string) {
  const row = await loadOwnedConversation(actor, idRaw);
  const db = getDb();
  const messages = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, row.id))
    .orderBy(chatMessages.createdAt, chatMessages.id)
    .limit(500);
  return {
    conversation: serializeConversation(row, messages.length),
    messages: messages.map(serializeChatMessage),
  };
}

const createConversationSchema = z.object({
  workspaceId: uuidSchema,
  title: z.string().trim().min(1).max(80).optional(),
});

export async function createCopilotConversation(actor: SessionActor, input: unknown) {
  const data = createConversationSchema.parse(input);
  await assertWorkspacePermission(actor, data.workspaceId, "view_analytics");
  const [row] = await getDb()
    .insert(copilotConversations)
    .values({
      workspaceId: data.workspaceId,
      userId: actor.id,
      title: data.title?.trim() || "New chat",
    })
    .returning();
  return serializeConversation(row, 0);
}

const renameConversationSchema = z.object({
  title: z.string().trim().min(1).max(80),
});

export async function renameCopilotConversation(actor: SessionActor, idRaw: string, input: unknown) {
  const data = renameConversationSchema.parse(input);
  const existing = await loadOwnedConversation(actor, idRaw);
  const [row] = await getDb()
    .update(copilotConversations)
    .set({ title: data.title })
    .where(eq(copilotConversations.id, existing.id))
    .returning();
  const db = getDb();
  const cnt = await db.select({ count: sql<number>`count(*)::int` }).from(chatMessages).where(eq(chatMessages.conversationId, row.id));
  return serializeConversation(row, Number(cnt[0]?.count ?? 0));
}

export async function deleteCopilotConversation(actor: SessionActor, idRaw: string) {
  const existing = await loadOwnedConversation(actor, idRaw);
  // FK on chat_messages.conversation_id has ON DELETE CASCADE — deletes only this chat's messages.
  await getDb().delete(copilotConversations).where(eq(copilotConversations.id, existing.id));
  return { deleted: true, id: existing.id };
}
