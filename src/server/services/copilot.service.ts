import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { aiCreditTransactions, calendarItems, chatMessages, copilotConversations, creatives, users } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspacePermission } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeChatMessage } from "@/server/serializers";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { rateLimit } from "@/server/http/rate-limit";
import { logger } from "@/server/logger";
import { recordAudit } from "@/server/audit";
import { createMarketingAI } from "@/server/ai/registry";
import { LocalMediaStorage } from "@/server/ai/storage";
import { AiProviderError, toAiAppError } from "@/server/ai/errors";
import { assertUserHasCredits } from "@/server/ai/credits";
import type { MarketingAICard } from "@/server/ai/types";

const askSchema = z.object({
  workspaceId: uuidSchema,
  content: z.string().trim().min(1).max(5000),
  // Optional chat session grouping — omitted keeps exact legacy single-stream behavior.
  conversationId: uuidSchema.optional(),
});

/**
 * AI Copilot ask flow (port of legacy CopilotController::ask backed by the MarketingAI provider contract):
 * - Requires view_analytics on workspace (owner or granted freelancer).
 * - Charges 1 AI credit on the CALLING USER (legacy User::whereKey($request->user()->id)), never the workspace owner
 *   unless they are the caller. Enforces ai_credits_used < ai_credits_limit (429 before calling provider).
 * - Provider runs outside DB transactions (no row lock held across network calls).
 * - Atomic DB transaction on success: conditional credit increment (guards concurrent over-charge), user & assistant
 *   chat messages, generated creative row + appended creativeId card, plan calendar drafts (status draft),
 *   credit transaction ledger row, and audit log ('copilot.asked' with creditsUsed) all commit or roll back together.
 */
export async function askCopilot(actor: SessionActor, input: unknown) {
  const data = askSchema.parse(input);
  const access = await assertWorkspacePermission(actor, data.workspaceId, "view_analytics");
  const workspace = access.workspace;
  const conversationId = data.conversationId ?? null;
  if (conversationId) {
    const convRows = await getDb().select().from(copilotConversations).where(eq(copilotConversations.id, conversationId)).limit(1);
    const conv = convRows[0];
    if (!conv || conv.userId !== actor.id || conv.workspaceId !== workspace.id) {
      throw new AppError({ message: "Chat not found", status: 404, code: "NOT_FOUND" });
    }
  }
  await rateLimit(`copilot:${actor.id}`, 30, 60_000);

  const db = getDb();
  const userRows = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
  const caller = userRows[0];
  if (!caller) throw new AppError({ message: "User not found", status: 404, code: "NOT_FOUND" });
  assertUserHasCredits(caller.aiCreditsUsed, caller.aiCreditsLimit);

  const fallbackEvents: Array<{ reason: string }> = [];
  const resolved = createMarketingAI({
    onEvent: (event) => {
      if (event.type === "fallback") fallbackEvents.push({ reason: event.reason });
    },
  });

  const aiWorkspace = {
    id: workspace.id,
    name: workspace.name,
    industry: workspace.industry ?? null,
    currency: workspace.currency ?? "USD",
    timezone: workspace.timezone ?? "UTC",
  };
  const aiUser = {
    id: caller.id,
    name: caller.name,
    role: caller.role,
    aiCreditsUsed: caller.aiCreditsUsed,
    aiCreditsLimit: caller.aiCreditsLimit,
  };
  const content = data.content;
  const startedAt = performance.now();
  let response;
  try {
    response = await resolved.ai.respond(aiWorkspace, aiUser, content);
  } catch (err) {
    const durationMs = Math.round(performance.now() - startedAt);
    const appErr = toAiAppError(err, resolved.timeoutSeconds);
    logger.error("AI copilot provider failed — no credits charged and no chat rows persisted", {
      workspaceId: workspace.id,
      userId: actor.id,
      requestedProvider: resolved.driver,
      providerReason: err instanceof AiProviderError ? err.reason : "unknown",
      durationMs,
      error: appErr.message,
    });
    throw appErr;
  }
  const durationMs = Math.round(performance.now() - startedAt);
  const providerUsed = fallbackEvents.length > 0 ? "sandbox" : resolved.driver;

  let persisted: {
    userRow: typeof chatMessages.$inferSelect;
    botRow: typeof chatMessages.$inferSelect;
    creativeId: string | null;
    planCount: number;
    creditsUsed: number;
  };

  try {
    persisted = await db.transaction(async (tx) => {
      const [charged] = await tx
        .update(users)
        .set({ aiCreditsUsed: sql`${users.aiCreditsUsed} + 1`, updatedAt: new Date() })
        .where(and(eq(users.id, actor.id), sql`${users.aiCreditsUsed} < ${users.aiCreditsLimit}`))
        .returning();
      if (!charged) {
        // Another concurrent request consumed the last credit — rolls back entire transaction.
        throw new AppError({
          message: "AI credit limit reached. Ask an admin to adjust your plan or limit.",
          status: 429,
          code: "RATE_LIMITED",
        });
      }

      let createdCreativeRow: typeof creatives.$inferSelect | null = null;
      if (response.creative) {
        const c = response.creative;
        const [row] = await tx
          .insert(creatives)
          .values({
            workspaceId: workspace.id,
            title: c.title,
            caption: c.caption ?? null,
            headline: c.headline ?? null,
            hue: c.hue,
            platform: c.platform,
            kind: "generated",
            path: c.path ?? null,
            aspectRatio: c.aspect_ratio || "4:5",
            processingStatus: "ready",
            mimeType: c.path?.endsWith(".svg") ? "image/svg+xml" : null,
            createdBy: actor.id,
          })
          .returning();
        createdCreativeRow = row ?? null;
      }

      const botCards: MarketingAICard[] = [...(response.cards ?? [])];
      if (createdCreativeRow) {
        // Legacy CopilotController appends a creative card referencing the persisted creative ID.
        botCards.push({
          kind: "creative",
          title: createdCreativeRow.title,
          body: createdCreativeRow.caption ?? "",
          creativeId: createdCreativeRow.id,
        });
      }

      const userAt = new Date();
      if (conversationId) {
        // Verify conversation still exists inside the atomic transaction (rollback credits/messages if deleted).
        const existingConv = await tx
          .select()
          .from(copilotConversations)
          .where(and(eq(copilotConversations.id, conversationId), eq(copilotConversations.userId, actor.id)))
          .limit(1);
        if (!existingConv[0]) {
          throw new AppError({ message: "Chat not found", status: 404, code: "NOT_FOUND" });
        }
        const nextTitle =
          existingConv[0].title === "New chat"
            ? content.replace(/\s+/g, " ").trim().slice(0, 60) || existingConv[0].title
            : existingConv[0].title;
        await tx
          .update(copilotConversations)
          .set({ title: nextTitle, updatedAt: userAt })
          .where(eq(copilotConversations.id, conversationId));
      }
      const [userRow] = await tx
        .insert(chatMessages)
        .values({ workspaceId: workspace.id, userId: actor.id, conversationId, role: "user", content, cards: [], createdAt: userAt })
        .returning();
      const [botRow] = await tx
        .insert(chatMessages)
        .values({
          workspaceId: workspace.id,
          userId: actor.id,
          conversationId,
          role: "assistant",
          content: response.content,
          cards: botCards as unknown[],
          createdAt: new Date(userAt.getTime() + 1),
        })
        .returning();

      let planCount = 0;
      if (response.plan && response.plan.length > 0) {
        const inserted = await tx
          .insert(calendarItems)
          .values(
            response.plan.map((item) => ({
              workspaceId: workspace.id,
              date: item.date,
              time: item.time,
              channel: item.channel,
              kind: item.kind,
              title: item.title,
              caption: item.caption ?? null,
              status: "draft" as const,
              createdBy: actor.id,
            })),
          )
          .returning({ id: calendarItems.id });
        planCount = inserted.length;
      }

      await tx.insert(aiCreditTransactions).values({
        userId: actor.id,
        workspaceId: workspace.id,
        actorId: actor.id,
        type: "charge",
        delta: 1,
        limitDelta: 0,
        usedAfter: charged.aiCreditsUsed,
        limitAfter: charged.aiCreditsLimit,
        reason: "copilot.asked",
        provider: providerUsed,
        referenceId: botRow.id,
        metadata: {
          model: resolved.model,
          durationMs,
          fallbackUsed: fallbackEvents.length > 0,
          ...(fallbackEvents.length > 0 ? { fallbackFrom: resolved.driver } : {}),
        },
      });

      await recordAudit(tx, actor, {
        action: "copilot.asked",
        entityType: "workspace",
        entityId: workspace.id,
        workspaceId: workspace.id,
        summary: `Copilot responded in ${workspace.name}`,
        metadata: {
          creditsUsed: charged.aiCreditsUsed,
          aiCreditsLimit: charged.aiCreditsLimit,
          creditDelta: 1,
          provider: providerUsed,
          model: resolved.model,
          durationMs,
          chatMessageId: botRow.id,
          creativeId: createdCreativeRow?.id ?? null,
          planItemsCreated: planCount,
        },
      });

      return { userRow, botRow, creativeId: createdCreativeRow?.id ?? null, planCount, creditsUsed: charged.aiCreditsUsed };
    });
  } catch (err) {
    // Rollback safety: remove generated SVG file if the DB commit did not happen.
    if (response.creative?.path) {
      await new LocalMediaStorage().deletePublicPath(response.creative.path);
    }
    if (!(err instanceof AppError)) {
      logger.error("AI copilot persistence transaction failed — rolled back credit charge", {
        workspaceId: workspace.id,
        userId: actor.id,
        error: (err as Error)?.message,
      });
    } else {
      logger.warn("AI copilot request rolled back", {
        workspaceId: workspace.id,
        userId: actor.id,
        code: err.code,
        status: err.status,
      });
    }
    throw err;
  }

  logger.info("AI copilot response generated", {
    workspaceId: workspace.id,
    userId: actor.id,
    provider: providerUsed,
    model: resolved.model,
    durationMs,
    creditsUsed: persisted.creditsUsed,
    planItemsCreated: persisted.planCount,
    creativeCreated: persisted.creativeId !== null,
  });

  return {
    userMsg: serializeChatMessage(persisted.userRow),
    botMsg: serializeChatMessage(persisted.botRow),
    createdCreative: persisted.creativeId !== null,
    creativeId: persisted.creativeId,
    provider: providerUsed,
  };
}

/** Conversation history for caller within a workspace (legacy bootstrap chats: workspace_id + user_id). */
export async function listCopilotHistory(actor: SessionActor, searchParams: URLSearchParams) {
  const workspaceIdRaw = (searchParams.get("workspaceId") ?? "").trim();
  if (!workspaceIdRaw) throw fieldError("workspaceId", "workspaceId is required");
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  await assertWorkspacePermission(actor, workspaceId, "view_analytics");

  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "200", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, limitRaw)) : 200;
  const filters = [eq(chatMessages.workspaceId, workspaceId), eq(chatMessages.userId, actor.id)];
  // Optional legacyOnly=1 returns only pre-conversation messages; default behavior unchanged.
  if (searchParams.get("legacyOnly") === "1") filters.push(isNull(chatMessages.conversationId));
  const rows = await getDb()
    .select()
    .from(chatMessages)
    .where(and(...filters))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit);
  return rows.reverse().map(serializeChatMessage);
}
