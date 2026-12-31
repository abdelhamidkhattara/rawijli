import "server-only";

import { AppError } from "./errors";
import { getReadyRedisClient, markRedisTemporarilyUnavailable, getRedisKeyPrefix } from "@/server/redis/client";
import { logger } from "@/server/logger";

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

type RlMetrics = {
  redisAllowed: number;
  redisLimited: number;
  localFallbackChecks: number;
  localFallbackLimited: number;
  redisErrors: number;
};

declare global {
  var __rawijliRateLimitMetrics: RlMetrics | undefined;
}

const metrics: RlMetrics = (globalThis.__rawijliRateLimitMetrics ??= {
  redisAllowed: 0,
  redisLimited: 0,
  localFallbackChecks: 0,
  localFallbackLimited: 0,
  redisErrors: 0,
});

/**
 * Atomic fixed-window counter in Redis: first `limit` requests allowed, `limit + 1` -> rejected.
 * Also returns PTTL so callers can emit an accurate Retry-After header.
 */
const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return {current, redis.call("PTTL", KEYS[1])}
`;

let lastWarnAt = 0;
function warnRateLimitFallback() {
  const now = Date.now();
  if (now - lastWarnAt < 30_000) return;
  lastWarnAt = now;
  logger.warn("Redis rate limit unavailable — using local in-memory rate limit fallback");
}

export type RateLimitCheckResult = {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
};

/**
 * Non-throwing rate limit decision shared by HTTP routes (via rateLimit) and proxy.ts (returns JSON 429 directly).
 * Uses Redis atomic Lua INCR + PEXPIRE so limits are shared across all Next server processes.
 * On transient Redis errors falls back to local in-memory buckets so limits are NEVER disabled.
 */
export async function checkRateLimit(key: string, limit: number, windowMs: number): Promise<RateLimitCheckResult> {
  const redis = await getReadyRedisClient();
  if (redis) {
    try {
      const redisKey = `${getRedisKeyPrefix()}:ratelimit:${encodeURIComponent(key)}`;
      const reply = (await redis.eval(RATE_LIMIT_LUA, 1, redisKey, String(windowMs))) as [unknown, unknown];
      const count = Number(Array.isArray(reply) ? reply[0] : reply);
      const pttl = Number(Array.isArray(reply) ? reply[1] : -1);
      if (!Number.isFinite(count)) throw new Error("Unexpected Redis rate counter reply");
      const retryAfterSeconds = pttl > 0 ? Math.max(1, Math.ceil(pttl / 1000)) : Math.max(1, Math.ceil(windowMs / 1000));
      if (count > limit) {
        metrics.redisLimited += 1;
        return { allowed: false, count, limit, retryAfterSeconds };
      }
      metrics.redisAllowed += 1;
      return { allowed: true, count, limit, retryAfterSeconds };
    } catch {
      markRedisTemporarilyUnavailable();
      metrics.redisErrors += 1;
      warnRateLimitFallback();
      // fall through to local rate limiter
    }
  }

  metrics.localFallbackChecks += 1;
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(k);
    }
  }
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: 1 <= limit, count: 1, limit, retryAfterSeconds: Math.ceil(windowMs / 1000) };
  }
  if (existing.count >= limit) {
    metrics.localFallbackLimited += 1;
    return {
      allowed: false,
      count: existing.count + 1,
      limit,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return {
    allowed: true,
    count: existing.count,
    limit,
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

/** Shared Redis-backed rate limiter: first `limit` requests allowed, `limit + 1` throws 429 RATE_LIMITED. */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<void> {
  const result = await checkRateLimit(key, limit, windowMs);
  if (!result.allowed) {
    throw new AppError({ message: "Too many requests", status: 429, code: "RATE_LIMITED" });
  }
}

function parseLimitValue(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * Legacy global authenticated API limit: 120 req/min per user.id (Limit::perMinute(120)->by(user.id ?: ip)).
 * Default 120 when unset; set to 0 to disable only the global limit (endpoint-specific limits stay active).
 */
export function getApiGlobalUserLimit(): number {
  return parseLimitValue(process.env.API_RATE_LIMIT_PER_MIN, 120);
}

/**
 * Global per-IP API limit enforced on all /api routes in proxy.ts (default = API_RATE_LIMIT_PER_MIN, default 120).
 * Independent override via API_IP_RATE_LIMIT_PER_MIN; set to 0 to disable only the per-IP global ceiling.
 */
export function getApiGlobalIpLimit(): number {
  const raw = process.env.API_IP_RATE_LIMIT_PER_MIN;
  return raw !== undefined && raw.trim() !== "" ? parseLimitValue(raw, 120) : getApiGlobalUserLimit();
}

export function getRateLimitMetrics(): RlMetrics {
  return { ...metrics };
}
