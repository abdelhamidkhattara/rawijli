import { logger } from "@/server/logger";
import { getOrStartBackgroundWorker, installBackgroundJobShutdownHooks } from "@/server/jobs/worker";
import { getRedisHealth } from "@/server/redis/client";

/**
 * Node.js-only startup (BullMQ worker + Redis health log).
 * Kept in a separate module so Edge instrumentation bundles never trace Node-only
 * dependencies (ioredis, bullmq, nodemailer, postgres) into Edge builds.
 */
export function registerNodeInstrumentation(): void {
  try {
    installBackgroundJobShutdownHooks();
    const started = getOrStartBackgroundWorker();
    const health = getRedisHealth();
    logger.info("Server Redis initialization", {
      redisConfigured: health.configured,
      keyPrefix: health.keyPrefix,
      backgroundWorkerStarted: Boolean(started),
    });
  } catch (err) {
    // Never block server startup on Redis availability — worker reconnects in background.
    logger.warn("Redis worker initialization deferred", { error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
  }
}
