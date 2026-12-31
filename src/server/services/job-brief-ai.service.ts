import "server-only";

import { z } from "zod";
import { assertWorkspaceOwner } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { uuidSchema } from "@/server/http/validate";
import { logger } from "@/server/logger";
import { createMarketingAI } from "@/server/ai/registry";
import { AiProviderError, toAiAppError } from "@/server/ai/errors";
import type { AiWorkspace } from "@/server/ai/types";

const briefSchema = z.object({ workspaceId: uuidSchema });

/**
 * Port of MarketplaceController::aiBrief -> MarketingAI::jobBrief.
 * Owner-only (legacy ownedWorkspace), read-only generation: does NOT persist a job brief,
 * does NOT charge AI credits and does NOT create chat messages (legacy behavior preserved).
 */
export async function generateJobBriefDraft(actor: SessionActor, input: unknown) {
  const data = briefSchema.parse(input);
  const workspaceRow = await assertWorkspaceOwner(actor, data.workspaceId);

  const aiWorkspace: AiWorkspace = {
    id: workspaceRow.id,
    name: workspaceRow.name,
    industry: workspaceRow.industry ?? null,
    currency: workspaceRow.currency ?? "USD",
    timezone: workspaceRow.timezone ?? "UTC",
  };

  const fallbackEvents: string[] = [];
  const resolved = createMarketingAI({
    onEvent: (event) => {
      if (event.type === "fallback") fallbackEvents.push(event.reason);
    },
  });
  const startedAt = performance.now();
  try {
    const brief = await resolved.ai.jobBrief(aiWorkspace);
    const durationMs = Math.round(performance.now() - startedAt);
    const providerUsed = fallbackEvents.length > 0 ? "sandbox" : resolved.driver;
    logger.info("AI job brief generated", {
      workspaceId: workspaceRow.id,
      userId: actor.id,
      provider: providerUsed,
      model: resolved.model,
      durationMs,
      creditsCharged: 0,
      fallbackUsed: fallbackEvents.length > 0,
    });
    return {
      title: brief.title,
      description: brief.description,
      skills: brief.skills,
      platforms: brief.platforms,
      budget: brief.budget,
    };
  } catch (err) {
    const durationMs = Math.round(performance.now() - startedAt);
    const appErr = toAiAppError(err, resolved.timeoutSeconds);
    logger.error("AI job brief provider failed — no credits charged", {
      workspaceId: workspaceRow.id,
      userId: actor.id,
      requestedProvider: resolved.driver,
      providerReason: err instanceof AiProviderError ? err.reason : "unknown",
      durationMs,
      error: appErr.message,
    });
    throw appErr;
  }
}
