import "server-only";

import { Worker, type Job } from "bullmq";
import { logger } from "@/server/logger";
import { isRedisConfigured, getRedisKeyPrefix, createDedicatedRedisClient } from "@/server/redis/client";
import {
  BACKGROUND_QUEUE_NAME,
  getBullPrefix,
  closeBackgroundJobQueue,
} from "./queue";
import { publishCalendarItemById, publishDueCalendarItems } from "@/server/services/publishing.service";
import { refreshExpiringConnectionTokens, syncConnectedLiveAccounts } from "@/server/services/connection-maintenance.service";
import { expireTrialingSubscriptions } from "@/server/services/subscription.service";
import { resetMonthlyAiCredits } from "@/server/ai/credits";

declare global {
  var __rawijliBullWorker: Worker | undefined;
  var __rawijliBullWorkerConn: unknown;
  var __rawijliJobShutdownHooksInstalled: boolean | undefined;
}

const systemActor = { id: null, role: "system" } as const;

async function processBackgroundJob(job: Job) {
  switch (job.name) {
    case "publish_calendar_item": {
      const itemId = (job.data as { itemId?: unknown }).itemId;
      if (typeof itemId !== "string" || !itemId) throw new Error("publish_calendar_item requires itemId");
      return publishCalendarItemById(itemId, systemActor);
    }
    case "publish_due_calendar":
      return publishDueCalendarItems(systemActor);
    case "refresh_connection_tokens":
      return refreshExpiringConnectionTokens(systemActor);
    case "sync_live_accounts":
      return syncConnectedLiveAccounts(systemActor);
    case "expire_trials":
      return expireTrialingSubscriptions(systemActor);
    case "reset_monthly_credits":
      return resetMonthlyAiCredits({ actor: null, trigger: "redis-queue" });
    default:
      throw new Error(`Unsupported background job: ${job.name}`);
  }
}

/**
 * Starts (once per Node process) the BullMQ Redis worker executing real domain services.
 * Returns null when Redis is not configured or REDIS_JOBS_WORKER=false (manual/inline execution unaffected).
 */
export function getOrStartBackgroundWorker(): Worker | null {
  if (!isRedisConfigured() || process.env.REDIS_JOBS_WORKER === "false") return null;
  if (globalThis.__rawijliBullWorker) return globalThis.__rawijliBullWorker;

  const connection = createDedicatedRedisClient();
  if (!connection) throw new Error("Redis is not configured");
  globalThis.__rawijliBullWorkerConn = connection;

  const worker = new Worker(BACKGROUND_QUEUE_NAME, processBackgroundJob, {
    connection,
    prefix: getBullPrefix(),
    concurrency: 2,
  });

  worker.on("error", (err) => {
    logger.warn("Redis background worker error", { error: err.message.slice(0, 200) });
  });
  worker.on("failed", (job, err) => {
    logger.warn("Background job attempt failed", {
      jobId: job?.id ?? null,
      name: job?.name ?? "unknown",
      attemptsMade: job?.attemptsMade ?? 0,
      error: err.message.slice(0, 200),
    });
  });
  worker.on("completed", (job) => {
    logger.info("Background job completed", { jobId: String(job.id), name: job.name, attemptsMade: job.attemptsMade });
  });

  globalThis.__rawijliBullWorker = worker;
  logger.info("Redis background worker started", { queue: BACKGROUND_QUEUE_NAME, keyPrefix: getRedisKeyPrefix() });
  return worker;
}

export async function closeBackgroundJobs(): Promise<void> {
  const w = globalThis.__rawijliBullWorker;
  globalThis.__rawijliBullWorker = undefined;
  if (w) {
    try { await w.close(); } catch { /* ignore */ }
  }
  await closeBackgroundJobQueue();
}

export function installBackgroundJobShutdownHooks(): void {
  if (globalThis.__rawijliJobShutdownHooksInstalled) return;
  globalThis.__rawijliJobShutdownHooksInstalled = true;
  const closeOnSignal = () => {
    void closeBackgroundJobs().finally(async () => {
      const { closeAllRedisConnections } = await import("@/server/redis/client");
      await closeAllRedisConnections();
    });
  };
  process.once("SIGINT", closeOnSignal);
  process.once("SIGTERM", closeOnSignal);
}
