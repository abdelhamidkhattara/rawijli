import "server-only";

import { Queue } from "bullmq";
import { z } from "zod";
import { AppError } from "@/server/http/errors";
import { isRedisConfigured, getRedisKeyPrefix, createDedicatedRedisClient } from "@/server/redis/client";

export const BACKGROUND_QUEUE_NAME = "rawijli-background-jobs";

export const BACKGROUND_JOB_NAMES = [
  "publish_calendar_item",
  "publish_due_calendar",
  "refresh_connection_tokens",
  "sync_live_accounts",
  "expire_trials",
  "reset_monthly_credits",
] as const;

export type BackgroundJobName = (typeof BACKGROUND_JOB_NAMES)[number];

const itemPayloadSchema = z.object({ itemId: z.string().uuid() });
const emptyPayloadSchema = z.record(z.string(), z.unknown()).default({});

const enqueueSchema = z.discriminatedUnion("job", [
  z.object({ job: z.literal("publish_calendar_item"), payload: itemPayloadSchema.optional(), itemId: z.string().uuid().optional() }),
  z.object({ job: z.literal("publish_due_calendar"), payload: emptyPayloadSchema.optional() }),
  z.object({ job: z.literal("refresh_connection_tokens"), payload: emptyPayloadSchema.optional() }),
  z.object({ job: z.literal("sync_live_accounts"), payload: emptyPayloadSchema.optional() }),
  z.object({ job: z.literal("expire_trials"), payload: emptyPayloadSchema.optional() }),
  z.object({ job: z.literal("reset_monthly_credits"), payload: emptyPayloadSchema.optional() }),
]);

declare global {
  var __rawijliBullQueue: Queue | undefined;
  var __rawijliBullQueueConn: unknown;
}

export function getBullPrefix(): string {
  return `${getRedisKeyPrefix()}:bull`;
}

export function getBackgroundJobQueue(): Queue {
  if (!isRedisConfigured()) {
    throw new AppError({
      message: "Redis is not configured (set REDIS_URL). Background job queue is unavailable.",
      status: 503,
      code: "REDIS_UNAVAILABLE",
      expose: true,
    });
  }
  if (!globalThis.__rawijliBullQueue) {
    const connection = createDedicatedRedisClient();
    if (!connection) throw new AppError({ message: "Redis is not configured", status: 503, code: "REDIS_UNAVAILABLE", expose: true });
    globalThis.__rawijliBullQueueConn = connection;
    globalThis.__rawijliBullQueue = new Queue(BACKGROUND_QUEUE_NAME, {
      connection,
      prefix: getBullPrefix(),
      defaultJobOptions: {
        // Legacy PublishCalendarItem $tries = 3 parity on retryable queue jobs.
        attempts: 3,
        backoff: { type: "exponential", delay: 1500 },
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 86400, count: 500 },
      },
    });
    globalThis.__rawijliBullQueue.on("error", () => {
      // Error listener prevents unhandled EventEmitter error crashes; client.ts logs throttled details.
    });
  }
  return globalThis.__rawijliBullQueue;
}

export async function closeBackgroundJobQueue(): Promise<void> {
  const q = globalThis.__rawijliBullQueue;
  globalThis.__rawijliBullQueue = undefined;
  if (q) {
    try { await q.close(); } catch { /* ignore */ }
  }
}

export async function enqueueBackgroundJob(input: unknown) {
  if (!isRedisConfigured()) {
    throw new AppError({
      message: "Redis is not configured (set REDIS_URL). Background job queue is unavailable.",
      status: 503,
      code: "REDIS_UNAVAILABLE",
      expose: true,
    });
  }

  const parsed = enqueueSchema.parse(input);
  let payload: Record<string, unknown> = {};
  if (parsed.job === "publish_calendar_item") {
    const candidate = parsed.payload ?? (parsed.itemId ? { itemId: parsed.itemId } : undefined);
    payload = itemPayloadSchema.parse(candidate ?? {});
  } else {
    payload = (parsed.payload ?? {}) as Record<string, unknown>;
  }

  const queue = getBackgroundJobQueue();
  const job = await queue.add(parsed.job, payload);
  return {
    jobId: String(job.id),
    name: parsed.job as BackgroundJobName,
    status: "queued" as const,
  };
}

export async function getBackgroundJobStatus(jobIdRaw: string) {
  const jobId = jobIdRaw.trim();
  if (!jobId || jobId.length > 128 || !/^[\w-]+$/.test(jobId)) {
    throw new AppError({ message: "Invalid job identifier", status: 422, code: "VALIDATION_ERROR" });
  }
  if (!isRedisConfigured()) {
    throw new AppError({
      message: "Redis is not configured (set REDIS_URL). Background job queue is unavailable.",
      status: 503,
      code: "REDIS_UNAVAILABLE",
      expose: true,
    });
  }

  const queue = getBackgroundJobQueue();
  const job = await queue.getJob(jobId);
  if (!job) return null;

  const state = await job.getState();
  // Re-read hash fields after observing terminal state so returnvalue/attemptsMade are never a stale pre-completion snapshot.
  const latest = state === "completed" || state === "failed" ? ((await queue.getJob(jobId)) ?? job) : job;
  return {
    jobId: String(latest.id),
    name: latest.name,
    state,
    attemptsMade: latest.attemptsMade,
    maxAttempts: latest.opts.attempts ?? 1,
    enqueuedAt: latest.timestamp,
    processedOn: latest.processedOn ?? null,
    finishedOn: latest.finishedOn ?? null,
    failedReason: latest.failedReason ? String(latest.failedReason).slice(0, 300) : null,
    returnvalue: state === "completed" ? (latest.returnvalue ?? null) : null,
  };
}
