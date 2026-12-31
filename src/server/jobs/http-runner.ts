import "server-only";

import type { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireCronOrAdmin, type MaintenanceActor } from "@/server/auth/cron-or-admin";
import { logger } from "@/server/logger";

/**
 * Shared HTTP runner for the 5 external cron endpoints.
 * - Preserves exact auth (CRON_SECRET Bearer or admin session + CSRF) and exact { data: ... } / error envelopes.
 * - Logs start/finish duration and failures structurally (never logs Authorization headers or CRON_SECRET).
 * - Unexpected failures propagate to withErrorHandling -> HTTP 500 { message, code: "INTERNAL_ERROR" } (never fake 200).
 */
export function runScheduledHttpJob<T>(
  jobKey: string,
  request: NextRequest,
  handler: (actor: MaintenanceActor) => Promise<T>,
) {
  return withErrorHandling(async () => {
    const actor = await requireCronOrAdmin(request);
    const startedAt = Date.now();
    const via = actor.role === "system" ? "cron-secret" : "admin-session";
    logger.info("Scheduled HTTP job started", { job: jobKey, via });
    try {
      const result = await handler(actor);
      const skipped = typeof result === "object" && result !== null && (result as { skipped?: unknown }).skipped === true;
      logger.info("Scheduled HTTP job completed", {
        job: jobKey,
        via,
        ok: true,
        skipped,
        durationMs: Date.now() - startedAt,
      });
      return ok(result);
    } catch (err) {
      logger.error("Scheduled HTTP job failed", {
        job: jobKey,
        via,
        ok: false,
        durationMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      });
      throw err;
    }
  });
}
