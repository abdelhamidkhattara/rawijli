import "server-only";

import { createHash } from "node:crypto";
import { getRedisCommandClient, getReadyRedisClient, markRedisTemporarilyUnavailable, getRedisKeyPrefix } from "./client";
import { logger } from "@/server/logger";

/**
 * Versioned shared cache-aside for public anonymous directory/profile data.
 * Invalidation = one atomic Redis INCR on the namespace version key, so old keys become
 * unreachable immediately on every server instance (no stale reads, no Redis FLUSH needed).
 * Never used for sessions, permissions, grants, bootstrap or private user data.
 */
type CacheMetrics = {
  hits: number;
  misses: number;
  writes: number;
  invalidations: number;
  errors: number;
};

declare global {
  var __rawijliCacheMetrics: CacheMetrics | undefined;
}

const metrics: CacheMetrics = (globalThis.__rawijliCacheMetrics ??= {
  hits: 0,
  misses: 0,
  writes: 0,
  invalidations: 0,
  errors: 0,
});

const VERSION_SUFFIX = "cache:pubdir:version";

function versionKey() {
  return `${getRedisKeyPrefix()}:${VERSION_SUFFIX}`;
}

function ttlSeconds(): number {
  const n = Number(process.env.PUBLIC_CACHE_TTL_SECONDS ?? 60);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 60;
}

async function buildCacheKey(redis: NonNullable<ReturnType<typeof getRedisCommandClient>>, keyMaterial: string) {
  const ver = (await redis.get(versionKey())) ?? "0";
  const digest = createHash("sha256").update(keyMaterial).digest("hex").slice(0, 32);
  return `${getRedisKeyPrefix()}:cache:pubdir:v${ver}:${digest}`;
}

export async function getCachedPublicJson<T>(keyMaterial: string): Promise<T | null> {
  const redis = await getReadyRedisClient();
  if (!redis) {
    metrics.misses += 1;
    return null;
  }
  try {
    const k = await buildCacheKey(redis, keyMaterial);
    const raw = await redis.get(k);
    if (raw === null) {
      metrics.misses += 1;
      return null;
    }
    const parsed = JSON.parse(raw) as T;
    metrics.hits += 1;
    return parsed;
  } catch (err) {
    markRedisTemporarilyUnavailable();
    metrics.errors += 1;
    metrics.misses += 1;
    logger.warn("Redis cache read failed — serving from Postgres", { error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
    return null;
  }
}

export async function setCachedPublicJson(keyMaterial: string, value: unknown): Promise<void> {
  const redis = await getReadyRedisClient();
  if (!redis) return;
  try {
    const k = await buildCacheKey(redis, keyMaterial);
    await redis.set(k, JSON.stringify(value), "EX", ttlSeconds());
    metrics.writes += 1;
  } catch (err) {
    markRedisTemporarilyUnavailable();
    metrics.errors += 1;
    logger.warn("Redis cache write failed", { error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
  }
}

/** Atomic cross-instance invalidation — increments version so all older cache keys become unreachable. */
export async function invalidatePublicDirectoryCache(): Promise<void> {
  const redis = await getReadyRedisClient();
  if (!redis) return;
  try {
    await redis.incr(versionKey());
    metrics.invalidations += 1;
  } catch (err) {
    markRedisTemporarilyUnavailable();
    metrics.errors += 1;
    logger.warn("Redis cache invalidation failed", { error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
  }
}

export function getPublicCacheMetrics(): CacheMetrics {
  return { ...metrics };
}
