import "server-only";

import Redis from "ioredis";
import { logger } from "@/server/logger";

declare global {
  var __rawijliRedisCommand: Redis | undefined;
  var __rawijliRedisDedicated: Set<Redis> | undefined;
  var __rawijliRedisLastWarnAt: number | undefined;
  var __rawijliRedisUnavailableUntil: number | undefined;
}

const dedicated = (globalThis.__rawijliRedisDedicated ??= new Set<Redis>());

function warnThrottled(message: string, err: unknown) {
  const now = Date.now();
  const last = globalThis.__rawijliRedisLastWarnAt ?? 0;
  if (now - last < 30_000) return;
  globalThis.__rawijliRedisLastWarnAt = now;
  const msg = err instanceof Error ? err.message : String(err);
  logger.warn(message, { error: msg.slice(0, 200) });
}

/** Reads and validates REDIS_URL (redis:// or rediss://) — never logs URL (may contain password). */
export function getRedisUrl(): string | null {
  const raw = process.env.REDIS_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "redis:" && u.protocol !== "rediss:") return null;
    return raw;
  } catch {
    return null;
  }
}

export function isRedisConfigured(): boolean {
  return Boolean(getRedisUrl());
}

export function getRedisKeyPrefix(): string {
  const raw = (process.env.REDIS_KEY_PREFIX || "rawijli").trim();
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  return clean || "rawijli";
}

/**
 * Shared non-blocking client for cache and rate-limit commands.
 * Fast-fail options (enableOfflineQueue: false, commandTimeout) ensure Redis outages never hang requests:
 * callers catch errors and fall back to Postgres (cache) or local in-memory buckets (rate limit).
 */
export function getRedisCommandClient(): Redis | null {
  const url = getRedisUrl();
  if (!url) return null;
  if (globalThis.__rawijliRedisCommand) return globalThis.__rawijliRedisCommand;

  const client = new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    commandTimeout: 1200,
    connectTimeout: 2000,
    retryStrategy: (times) => Math.min(times * 150, 2000),
  });
  client.on("error", (err) => warnThrottled("Redis command client connection error", err));
  client.on("end", () => {
    if (globalThis.__rawijliRedisCommand === client) globalThis.__rawijliRedisCommand = undefined;
  });
  globalThis.__rawijliRedisCommand = client;
  return client;
}

/**
 * Marks a transient Redis command/connect failure so subsequent requests skip Redis immediately
 * for a short cooldown instead of paying commandTimeout/connectTimeout on every request during an outage.
 * Callers always fall back safely (Postgres for public cache, local in-memory buckets for rate limits).
 */
export function markRedisTemporarilyUnavailable(cooldownMs = 5_000): void {
  globalThis.__rawijliRedisUnavailableUntil = Date.now() + cooldownMs;
}

export function clearRedisUnavailableCooldown(): void {
  globalThis.__rawijliRedisUnavailableUntil = 0;
}

/**
 * Returns the shared command client once it is connected (`status === "ready"`).
 * During initial handshake (typically <20ms on loopback) awaits `ready` with a bounded 1s timeout so
 * even cold-start requests use Redis rather than silently bypassing it.
 * During an outage cooldown window returns null immediately (zero added latency).
 */
export async function getReadyRedisClient(timeoutMs = 1_000): Promise<Redis | null> {
  const client = getRedisCommandClient();
  if (!client) return null;
  if (client.status === "ready") {
    clearRedisUnavailableCooldown();
    return client;
  }
  if (client.status === "end") return null;
  if ((globalThis.__rawijliRedisUnavailableUntil ?? 0) > Date.now()) return null;

  return new Promise<Redis | null>((resolve) => {
    let settled = false;
    const finish = (value: Redis | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off("ready", onReady);
      client.off("end", onEnd);
      if (value) clearRedisUnavailableCooldown();
      else markRedisTemporarilyUnavailable();
      resolve(value);
    };
    const onReady = () => finish(client);
    const onEnd = () => finish(null);
    const timer = setTimeout(() => finish(client.status === "ready" ? client : null), timeoutMs);
    client.once("ready", onReady);
    client.once("end", onEnd);
  });
}

/**
 * Fresh dedicated ioredis connection for BullMQ (Worker/Queue/QueueEvents).
 * BullMQ requires maxRetriesPerRequest: null on blocking workers and non-shared blocking sockets.
 * Tracked so closeAllRedisConnections() can cleanly close them on shutdown.
 */
export function createDedicatedRedisClient(): Redis | null {
  const url = getRedisUrl();
  if (!url) return null;
  const client = new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
    connectTimeout: 5000,
    retryStrategy: (times) => Math.min(times * 200, 3000),
  });
  dedicated.add(client);
  client.on("error", (err) => warnThrottled("Redis dedicated client connection error", err));
  client.on("end", () => dedicated.delete(client));
  return client;
}

export async function closeAllRedisConnections(): Promise<void> {
  const closeOne = async (client: Redis) => {
    try {
      if (client.status !== "end") await client.quit();
    } catch {
      try { client.disconnect(); } catch { /* ignore */ }
    }
  };

  const cmd = globalThis.__rawijliRedisCommand;
  globalThis.__rawijliRedisCommand = undefined;
  if (cmd) await closeOne(cmd);

  const all = Array.from(dedicated);
  dedicated.clear();
  await Promise.all(all.map(closeOne));
}

export function getRedisHealth() {
  const client = globalThis.__rawijliRedisCommand;
  return {
    configured: isRedisConfigured(),
    ready: client?.status === "ready",
    status: client?.status ?? (isRedisConfigured() ? "initializing" : "not_configured"),
    keyPrefix: getRedisKeyPrefix(),
  };
}
