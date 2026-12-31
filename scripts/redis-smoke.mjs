/**
 * Redis integration smoke suite (real HTTP + real ioredis + real BullMQ + real PostgreSQL).
 *
 * Safety guarantees:
 * - Refuses to run unless DATABASE_URL points at an isolated test database (test-db-guard + exact db name allowlist).
 * - Never targets port 3000 and never writes to the primary database (`rawijli_next`); asserts primary row counts never change (before === after).
 * - Uses dedicated Redis key prefixes (`rawijli-test-redis-...`) and cleans ONLY those keys via SCAN + UNLINK
 *   (never FLUSHALL / FLUSHDB).
 * - Spawns Next production servers directly via `process.execPath` (no .bat files on disk -> no passwords in temp files).
 * - Uses a passwordless DATABASE_URL + PGPASSWORD env and test-only SESSION_SECRET / CRON_SECRET values.
 *
 * Usage (orchestrator provides DATABASE_URL and PGPASSWORD, or full DATABASE_URL in env):
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:5432/rawijli_next_test PGPASSWORD=... REDIS_URL=redis://127.0.0.1:16379 node scripts/redis-smoke.mjs
 */
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";

const require = createRequire(import.meta.url);
const RedisMod = require("ioredis");
const Redis = RedisMod.default ?? RedisMod;
const pgMod = require("postgres");
const postgres = pgMod.default ?? pgMod;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const LOG_DIR = process.env.REDIS_SMOKE_LOG_DIR || path.join(process.env.TEMP || "/tmp", "rawijli-redis-smoke-logs");
fs.mkdirSync(LOG_DIR, { recursive: true });

const PORT_A = Number(process.env.REDIS_TEST_PORT_A || 3120);
const PORT_B = Number(process.env.REDIS_TEST_PORT_B || 3121);
const PORT_TMP = Number(process.env.REDIS_TEST_PORT_TMP || 3122);
for (const p of [PORT_A, PORT_B, PORT_TMP]) {
  if (p === 3000 || p < 1024 || p > 65535) {
    throw new Error(`Unsafe test port ${p} (port 3000 is reserved for the primary app).`);
  }
}
if (new Set([PORT_A, PORT_B, PORT_TMP]).size !== 3) {
  throw new Error("REDIS_TEST_PORT_A, REDIS_TEST_PORT_B, REDIS_TEST_PORT_TMP must be distinct.");
}

const RAW_DATABASE_URL = process.env.DATABASE_URL;
if (!RAW_DATABASE_URL) throw new Error("DATABASE_URL required");
const guardInfo = assertSafeTestDatabaseUrl(RAW_DATABASE_URL);
if (guardInfo.dbName !== "rawijli_next_test") {
  throw new Error(`redis-smoke hard-safety check: expected database "rawijli_next_test", got "${guardInfo.dbName}".`);
}
const parsedDbUrl = new URL(RAW_DATABASE_URL);
const dbPassword = decodeURIComponent(parsedDbUrl.password || "") || process.env.PGPASSWORD || "";
if (!dbPassword) throw new Error("PGPASSWORD or DATABASE_URL password required (never logged).");
parsedDbUrl.password = "";
const SAFE_DATABASE_URL = parsedDbUrl.toString(); // passwordless URL safe for logs / child env (password passed via PGPASSWORD)

const REDIS_URL = process.env.REDIS_TEST_REDIS_URL || process.env.REDIS_URL || "redis://127.0.0.1:16379";
const BASE_PREFIX = (process.env.REDIS_TEST_KEY_PREFIX || `rawijli-test-redis-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "");
const API_PREFIX = `${BASE_PREFIX}-api`;
const DOWN_PREFIX = `${BASE_PREFIX}-down`;
const IP120_PREFIX = `${BASE_PREFIX}-ip120`;
const SPOOF_PREFIX = `${BASE_PREFIX}-spoof`;
const ALL_TEST_PREFIXES = [BASE_PREFIX, API_PREFIX, DOWN_PREFIX, IP120_PREFIX, SPOOF_PREFIX];

const TEST_SESSION_SECRET = "test-session-secret-0123456789abcdef-rawijli-smoke";
const TEST_TOKEN_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const U = {
  owner: "10000000-0000-4000-8000-000000000001",
  marcus: "10000000-0000-4000-8000-000000000002",
  leila: "10000000-0000-4000-8000-000000000004",
  admin: "10000000-0000-4000-8000-000000000006",
};
const P = {
  leila: "30000000-0000-4000-8000-000000000001",
  jonas: "30000000-0000-4000-8000-000000000003",
  owen: "30000000-0000-4000-8000-000000000005",
};
const W = { lumina: "20000000-0000-4000-8000-000000000001", north: "20000000-0000-4000-8000-000000000002" };

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log("ok -", name);
  } else {
    failures.push(name);
    console.error("FAIL -", name, detail !== undefined ? ":: " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : "");
  }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}
function must(cond, msg, detail) {
  if (!cond) throw new Error(`FATAL prerequisite failed: ${msg} ${detail !== undefined ? JSON.stringify(detail).slice(0, 500) : ""}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const sql = postgres(SAFE_DATABASE_URL, { password: dbPassword, max: 2, onnotice: () => {} });
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 5000 });
redis.on("error", () => {});

const primaryUrl = new URL(SAFE_DATABASE_URL);
primaryUrl.pathname = "/rawijli_next";
const primarySql = postgres(primaryUrl.toString(), { password: dbPassword, max: 1, onnotice: () => {} });

const liveChildren = new Set();
const handlesByPort = new Map();

async function portListening(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: "127.0.0.1", port, timeout: 1000 });
    s.on("connect", () => { s.destroy(); resolve(true); });
    s.on("error", () => { s.destroy(); resolve(false); });
    s.on("timeout", () => { s.destroy(); resolve(false); });
  });
}

async function stopInstance(port) {
  const h = handlesByPort.get(port);
  const pids = new Set();
  if (h?.child?.pid) pids.add(String(h.child.pid));
  const netOut = spawnSync("netstat.exe", ["-ano"], { encoding: "utf8", windowsHide: true }).stdout || "";
  for (const line of netOut.split(/\r?\n/)) {
    if (!line.includes("LISTENING")) continue;
    const parts = line.trim().split(/\s+/);
    const local = parts[1] || "";
    if (local.endsWith(`:${port}`)) {
      const pid = parts[parts.length - 1];
      if (pid && pid !== "0") pids.add(pid);
    }
  }
  for (const pid of pids) {
    spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid], { stdio: "ignore", windowsHide: true });
  }
  handlesByPort.delete(port);
  for (let i = 0; i < 40; i++) {
    if (!(await portListening(port))) return;
    await sleep(250);
  }
}

async function startInstance(port, extraEnv = {}, label = "default") {
  await stopInstance(port);
  must(!(await portListening(port)), `port ${port} already occupied before spawn`);
  const base = `http://127.0.0.1:${port}`;
  const logPath = path.join(LOG_DIR, `redis-smoke-${port}-${label}.log`);
  const logFd = fs.openSync(logPath, "w");

  const env = {
    ...process.env,
    NODE_ENV: "production",
    DATABASE_URL: SAFE_DATABASE_URL,
    PGPASSWORD: dbPassword,
    SESSION_SECRET: TEST_SESSION_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY,
    CRON_SECRET: "",
    APP_URL: base,
    APP_ENV: "testing",
    AI_PROVIDER: "sandbox",
    PAYMENT_PROVIDER: "sandbox",
    REDIS_URL,
    REDIS_KEY_PREFIX: BASE_PREFIX,
    REDIS_JOBS_WORKER: "true",
    PUBLIC_CACHE_TTL_SECONDS: "60",
    API_RATE_LIMIT_PER_MIN: "0",
    API_IP_RATE_LIMIT_PER_MIN: "0",
    ...extraEnv,
  };
  delete env.__NEXT_PROCESSED_ENV;
  for (const k of ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGUSERNAME", "PGSERVICE", "PGSERVICEFILE"]) delete env[k];

  const child = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);
  liveChildren.add(child);
  const handle = { child, port, base, logPath, label };
  handlesByPort.set(port, handle);

  const t0 = Date.now();
  while (Date.now() - t0 < 60_000) {
    if (child.exitCode !== null) {
      throw new Error(`Server ${label} on ${port} exited early code=${child.exitCode}: ` + fs.readFileSync(logPath, "utf8").slice(-1500));
    }
    try {
      const r = await fetch(`${base}/up`, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return handle;
    } catch {
      // retry
    }
    await sleep(400);
  }
  throw new Error(`Server ${label} on ${port} did not become ready within 60s: ` + fs.readFileSync(logPath, "utf8").slice(-1500));
}

async function req(base, method, urlPath, opts = {}) {
  const { sess, body, headers: extraHeaders = {}, noCsrf = false, rawAuth } = opts;
  const headers = { ...extraHeaders };
  if (sess?.token) headers.cookie = `rawijli_session=${sess.token}`;
  if (sess?.csrf && !noCsrf && method !== "GET") headers["x-csrf-token"] = sess.csrf;
  if (rawAuth) headers.authorization = rawAuth;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + urlPath, { method, headers, body: payload, redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, json, data: json?.data, text, headers: res.headers };
}

async function login(base, email, password = "password", extraHeaders = {}) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  const cookies = res.headers.getSetCookie();
  const sc = cookies.find((c) => c.startsWith("rawijli_session="));
  const token = sc ? sc.split(";")[0].slice("rawijli_session=".length) : null;
  let json = null;
  try { json = await res.json(); } catch { /* ignore */ }
  return { status: res.status, token, csrf: json?.data?.csrfToken ?? null, data: json?.data, json };
}

async function delKeysByPattern(pattern) {
  let cursor = "0";
  let deleted = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
    cursor = next;
    if (keys.length) deleted += await redis.unlink(...keys);
  } while (cursor !== "0");
  return deleted;
}

async function resetRateLimitKeys(prefix) {
  return delKeysByPattern(`${prefix}:ratelimit:*`);
}

async function cleanTestDbAndSeed() {
  const rows = await sql`select tablename from pg_tables where schemaname = 'public' and tablename <> '__drizzle_migrations'`;
  const quoted = rows.map((r) => `"public"."${r.tablename.replace(/"/g, '""')}"`).join(", ");
  if (quoted) await sql.unsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
  const r = spawnSync(process.execPath, ["scripts/seed-fixtures.mjs"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: SAFE_DATABASE_URL, PGPASSWORD: dbPassword },
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error("seed-fixtures failed: " + (r.stdout || "") + (r.stderr || ""));
}

async function pollJobStatus(base, authOpts, jobId, timeoutMs = 30_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await req(base, "GET", `/api/admin/jobs/status/${encodeURIComponent(jobId)}`, authOpts);
    if (r.status === 200 && (r.data.state === "completed" || r.data.state === "failed")) return r;
    await sleep(300);
  }
  throw new Error(`Job ${jobId} did not reach terminal state within ${timeoutMs}ms`);
}

const today = new Date().toISOString().slice(0, 10);

async function runSuite() {
  console.log("== 1. Infrastructure connectivity & isolation guards ==");
  eq("Redis PING returns PONG", await redis.ping(), "PONG");
  const dbMeta = await sql`select current_database() as db, inet_server_port() as port`;
  eq("Connected to PostgreSQL rawijli_next_test on port 5432", { db: dbMeta[0].db, port: Number(dbMeta[0].port) }, { db: "rawijli_next_test", port: 5432 });
  const primaryBeforeRows = await primarySql`select current_database() as db, (select count(*)::int from users) as users, (select count(*)::int from workspaces) as workspaces, (select count(*)::int from calendar_items) as items, (select count(*)::int from chat_messages) as chats`;
  const primaryCountsBefore = { users: primaryBeforeRows[0].users, workspaces: primaryBeforeRows[0].workspaces, items: primaryBeforeRows[0].items, chats: primaryBeforeRows[0].chats };
  eq("Connected to primary rawijli_next for read-only before/after isolation snapshot", primaryBeforeRows[0].db, "rawijli_next");

  // Clean only our own test namespace prefixes before starting
  for (const p of ALL_TEST_PREFIXES) await delKeysByPattern(`${p}:*`);
  const primaryKeysBefore = new Set(await redis.keys("rawijli:*"));

  await cleanTestDbAndSeed();
  const seededCount = await sql`select count(*)::int as c from users`;
  eq("rawijli_next_test seeded with 6 fixture users", seededCount[0].c, 6);

  console.log(`== 2. Starting real Next servers A (${PORT_A}) and B (${PORT_B}) sharing REDIS_KEY_PREFIX=${BASE_PREFIX} ==`);
  const A = (await startInstance(PORT_A, {}, "main-a")).base;
  const B = (await startInstance(PORT_B, {}, "main-b")).base;
  check("Servers A and B boot with Redis worker enabled (/up 200)", true);

  console.log("== 3. Shared Redis public directory cache ==");
  const dir1 = await req(A, "GET", "/api/public/freelancers");
  check("GET /api/public/freelancers -> 200 plain array in data", dir1.status === 200 && Array.isArray(dir1.data), dir1.status);
  eq("Seed public directory has 2 approved visible freelancers (Leila & Jonas, not Owen)", dir1.data.map((f) => f.id).sort(), [P.leila, P.jonas].sort());
  const dirB1 = await req(B, "GET", "/api/public/freelancers");
  eq("Instance B returns identical public directory data via shared Redis", dirB1.data, dir1.data);

  // Cache key for default (empty canonical query) material uses version key (default v0 if version key not yet created)
  let pubCacheKeys = await delNonKeysAndReturnKeys(`${BASE_PREFIX}:cache:pubdir:*`);
  async function delNonKeysAndReturnKeys(pattern) {
    const found = [];
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
      cursor = next;
      found.push(...keys);
    } while (cursor !== "0");
    return found.filter((k) => !k.endsWith(":version"));
  }
  check("Redis contains versioned public directory cache keys under test prefix", pubCacheKeys.length >= 1, pubCacheKeys);

  let matchedCachedPayload = false;
  let ttlPositive = false;
  for (const k of pubCacheKeys) {
    const raw = await redis.get(k);
    if (!raw) continue;
    const ttl = await redis.ttl(k);
    if (ttl > 0 && ttl <= 60) ttlPositive = true;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && JSON.stringify(parsed.map((x) => x.id).sort()) === JSON.stringify([P.leila, P.jonas].sort())) {
        matchedCachedPayload = true;
      }
    } catch { /* ignore non-array cache values */ }
  }
  check("Cached JSON in Redis matches real public directory HTTP array", matchedCachedPayload);
  check("Cached entries carry bounded positive TTL (<=60s)", ttlPositive);

  // Unapproved profile must 404 and never be cached as success
  const owenPub1 = await req(A, "GET", `/api/public/freelancers/${P.owen}`);
  eq("Unapproved freelancer profile returns 404 NOT_FOUND", { status: owenPub1.status, code: owenPub1.json?.code }, { status: 404, code: "NOT_FOUND" });
  const owenPubB = await req(B, "GET", `/api/public/freelancers/${P.owen}`);
  eq("Unapproved freelancer still 404 on instance B (404 not cached as success)", owenPubB.status, 404);

  console.log("== 4. Cache-aside immediate cross-instance invalidation via Redis version INCR ==");
  const leilaSess = await login(A, "freelancer@rawijli.com");
  eq("Leila login 200", leilaSess.status, 200);
  must(leilaSess.token && leilaSess.csrf, "Leila session/csrf present");
  const versionKey = `${BASE_PREFIX}:cache:pubdir:version`;
  const verBefore = Number((await redis.get(versionKey)) ?? "0");
  const leilaEntry = dir1.data.find((f) => f.id === P.leila);
  const origHeadline = leilaEntry.headline;
  const origRate = Number(leilaEntry.hourlyRate);
  const newHeadline = `Redis Invalidation Probe ${Date.now()}`;

  const patchRes = await req(A, "PATCH", "/api/profile", { sess: leilaSess, body: { headline: newHeadline, hourlyRate: origRate + 1 } });
  check("Leila PATCH /api/profile succeeds (200)", patchRes.status === 200, patchRes.text.slice(0, 300));
  const verAfterPatch = Number((await redis.get(versionKey)) ?? "0");
  check("Redis cache version key atomically incremented on profile mutation", verAfterPatch > verBefore, { verBefore, verAfterPatch });

  const dirAfterA = await req(A, "GET", "/api/public/freelancers");
  const dirAfterB = await req(B, "GET", "/api/public/freelancers");
  eq("Instance A immediately serves new headline (no stale cache)", dirAfterA.data.find((f) => f.id === P.leila)?.headline, newHeadline);
  eq("Instance B immediately serves new headline (cross-instance invalidation)", dirAfterB.data.find((f) => f.id === P.leila)?.headline, newHeadline);

  const profAfter = await req(B, "GET", `/api/public/freelancers/${P.leila}`);
  check("Public single-profile endpoint reflects updated hourlyRate immediately", profAfter.status === 200 && Number(profAfter.data?.hourlyRate ?? profAfter.data?.profile?.hourlyRate) === origRate + 1, JSON.stringify(profAfter.data).slice(0, 250));

  const verBeforeRestore = Number((await redis.get(versionKey)) ?? "0");
  const restoreRes = await req(A, "PATCH", "/api/profile", { sess: leilaSess, body: { headline: origHeadline, hourlyRate: origRate } });
  check("Leila profile restored via API (200)", restoreRes.status === 200);
  check("Cache version incremented again on restore", Number((await redis.get(versionKey)) ?? "0") > verBeforeRestore);
  const dirRestored = await req(B, "GET", "/api/public/freelancers");
  eq("Directory back to original Leila headline on B", dirRestored.data.find((f) => f.id === P.leila)?.headline, origHeadline);

  console.log("== 5. Shared Redis rate limiting (atomic Lua counter + TTL) ==");
  await resetRateLimitKeys(BASE_PREFIX);
  const ipLocal = { "x-forwarded-for": "203.0.113.11" };
  let first20All401 = true;
  for (let i = 0; i < 20; i++) {
    const r = await req(A, "POST", "/api/auth/login", { body: { email: "owner@rawijli.com", password: `wrong-pass-${i}` }, headers: ipLocal });
    if (r.status !== 401) first20All401 = false;
  }
  check("Login attempts 1..20 from same IP on A -> 401", first20All401);
  const login21 = await req(A, "POST", "/api/auth/login", { body: { email: "owner@rawijli.com", password: "wrong-pass-21" }, headers: ipLocal });
  eq("Login attempt 21 -> 429 RATE_LIMITED", { status: login21.status, code: login21.json?.code }, { status: 429, code: "RATE_LIMITED" });
  const rlKey = `${BASE_PREFIX}:ratelimit:login%3A203.0.113.11`;
  const rlCount = Number(await redis.get(rlKey));
  const rlTtl = await redis.ttl(rlKey);
  check("Redis login rate-limit key holds count >= 21 and positive TTL <= 60s", rlCount >= 21 && rlTtl > 0 && rlTtl <= 60, { rlCount, rlTtl });

  // Cross-instance: 12 on A + 8 on B = 20 allowed; 21st on B must 429 (proves shared Redis counter across OS processes)
  await resetRateLimitKeys(BASE_PREFIX);
  const ipShared = { "x-forwarded-for": "203.0.113.77" };
  let a12ok = true;
  for (let i = 0; i < 12; i++) {
    const r = await req(A, "POST", "/api/auth/login", { body: { email: "marcus@northpeak.fit", password: `bad-${i}` }, headers: ipShared });
    if (r.status !== 401) a12ok = false;
  }
  let b8ok = true;
  for (let i = 0; i < 8; i++) {
    const r = await req(B, "POST", "/api/auth/login", { body: { email: "marcus@northpeak.fit", password: `bad-b-${i}` }, headers: ipShared });
    if (r.status !== 401) b8ok = false;
  }
  check("12 login attempts on A + 8 on B all 401 (combined = 20 allowed)", a12ok && b8ok);
  const sharedKey = `${BASE_PREFIX}:ratelimit:login%3A203.0.113.77`;
  eq("Single shared Redis counter equals 20 across two processes", Number(await redis.get(sharedKey)), 20);
  const cross21B = await req(B, "POST", "/api/auth/login", { body: { email: "marcus@northpeak.fit", password: "bad-b-21" }, headers: ipShared });
  eq("21st login attempt on B (second process) -> 429 RATE_LIMITED via shared Redis", { status: cross21B.status, code: cross21B.json?.code }, { status: 429, code: "RATE_LIMITED" });
  const cross22A = await req(A, "POST", "/api/auth/login", { body: { email: "marcus@northpeak.fit", password: "bad-a-22" }, headers: ipShared });
  eq("Subsequent attempt on A also 429", cross22A.status, 429);

  // Optional global per-user API limit on isolated temp instance on PORT_TMP
  await resetRateLimitKeys(API_PREFIX);
  const C = (await startInstance(PORT_TMP, { REDIS_KEY_PREFIX: API_PREFIX, API_RATE_LIMIT_PER_MIN: "5", API_IP_RATE_LIMIT_PER_MIN: "0" }, "api-limit")).base;
  const adminOnC = await login(C, "admin@rawijli.com");
  eq("Admin login on API-limited instance C 200", adminOnC.status, 200);
  // POST /api/calendar calls requireAuth(request): global per-user limiter runs before body validation ({} -> 422, zero side effects).
  let first5AuthAllowed = true;
  for (let i = 0; i < 5; i++) {
    const r = await req(C, "POST", "/api/calendar", { sess: adminOnC, body: {} });
    if (r.status !== 422) first5AuthAllowed = false;
  }
  check("First 5 authenticated requests passing requireAuth(request) reach validation (422) with API_RATE_LIMIT_PER_MIN=5", first5AuthAllowed);
  const sixthBoot = await req(C, "POST", "/api/calendar", { sess: adminOnC, body: {} });
  eq("6th authenticated request -> 429 RATE_LIMITED (per-user Redis limit)", { status: sixthBoot.status, code: sixthBoot.json?.code }, { status: 429, code: "RATE_LIMITED" });
  await stopInstance(PORT_TMP);
  check(`Temporary API-limit instance on ${PORT_TMP} stopped cleanly (port closed)`, !(await portListening(PORT_TMP)));

  // Clear test namespace rate-limit keys so subsequent real logins/registers are not throttled by rate-limit probes
  await resetRateLimitKeys(BASE_PREFIX);

  console.log("== 6. BullMQ background jobs: auth matrix, validation & real domain execution ==");
  const adminSess = await login(A, "admin@rawijli.com");
  const ownerSess = await login(A, "owner@rawijli.com");
  eq("Admin and owner sessions established on A", [adminSess.status, ownerSess.status], [200, 200]);
  must(adminSess.token && adminSess.csrf && ownerSess.token && ownerSess.csrf, "admin/owner tokens+csrf");

  eq("Anonymous POST enqueue -> 401", (await req(A, "POST", "/api/admin/jobs/enqueue", { body: { job: "expire_trials", payload: {} } })).status, 401);
  eq("Anonymous GET job status -> 401", (await req(A, "GET", "/api/admin/jobs/status/nonexistent-job")).status, 401);
  eq("Non-admin owner + CSRF POST enqueue -> 403", (await req(A, "POST", "/api/admin/jobs/enqueue", { sess: ownerSess, body: { job: "expire_trials", payload: {} } })).status, 403);
  eq("Admin without CSRF POST enqueue -> 403", (await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, noCsrf: true, body: { job: "expire_trials", payload: {} } })).status, 403);
  eq("Unknown job name -> 422", (await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "not_a_real_job" } })).status, 422);
  eq("publish_calendar_item missing itemId -> 422", (await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "publish_calendar_item", payload: {} } })).status, 422);
  eq("publish_calendar_item non-uuid itemId -> 422", (await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "publish_calendar_item", payload: { itemId: "not-a-uuid" } } })).status, 422);
  eq("Status for unknown job id -> 404", (await req(A, "GET", "/api/admin/jobs/status/does-not-exist-99999", { sess: adminSess })).status, 404);

  // 6a. publish_calendar_item success via sandbox Facebook Page connection
  const fbItemRes = await req(A, "POST", "/api/calendar", {
    sess: ownerSess,
    body: { workspaceId: W.lumina, date: today, time: "08:00", channel: "facebook", kind: "organic", title: "BullMQ FB sandbox publish", caption: "Published by real BullMQ worker", status: "scheduled" },
  });
  eq("Owner creates scheduled facebook calendar item via POST /api/calendar -> 201", fbItemRes.status, 201);
  const fbItemId = fbItemRes.data.id;

  const enqFb = await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "publish_calendar_item", payload: { itemId: fbItemId } } });
  eq("Enqueue publish_calendar_item -> 202 status queued with jobId", { status: enqFb.status, codeStatus: enqFb.data?.status, hasJobId: typeof enqFb.data?.jobId === "string" && enqFb.data.jobId.length > 0 }, { status: 202, codeStatus: "queued", hasJobId: true });
  const fbJobId = String(enqFb.data.jobId);
  const bullJobKey = `${BASE_PREFIX}:bull:rawijli-background-jobs:${fbJobId}`;
  check("BullMQ job hash key exists in Redis under <prefix>:bull namespace", (await redis.exists(bullJobKey)) === 1);

  const fbFinal = await pollJobStatus(A, { sess: adminSess }, fbJobId);
  eq("BullMQ job status endpoint reports state=completed", fbFinal.data.state, "completed");
  eq("Job maxAttempts = 3 (legacy tries parity)", fbFinal.data.maxAttempts, 3);
  eq("Job returnvalue: outcome=published, isSandbox=true, correct itemId", { outcome: fbFinal.data.returnvalue?.outcome, isSandbox: fbFinal.data.returnvalue?.isSandbox, itemId: fbFinal.data.returnvalue?.itemId }, { outcome: "published", isSandbox: true, itemId: fbItemId });

  const fbDb = await sql`select status, published_at from calendar_items where id = ${fbItemId}`;
  check("Postgres calendar item status=published and published_at set", fbDb[0].status === "published" && fbDb[0].published_at !== null);
  const fbAttempt = await sql`select status, error from publishing_attempts where calendar_item_id = ${fbItemId}`;
  check("publishing_attempts row status=published with null error", fbAttempt[0]?.status === "published" && fbAttempt[0]?.error === null, fbAttempt);
  const fbAudit = await sql`select action from audit_logs where action = 'calendar.published' and entity_id = ${fbItemId}`;
  check("audit_logs records calendar.published for worker-published item", fbAudit.length === 1);

  // 6b. publish_calendar_item honest failure (no instagram 'profile' connection in seed)
  const igItemRes = await req(A, "POST", "/api/calendar", {
    sess: ownerSess,
    body: { workspaceId: W.lumina, date: today, time: "09:00", channel: "instagram", kind: "organic", title: "BullMQ IG missing connection test", status: "scheduled" },
  });
  eq("Owner creates scheduled instagram calendar item -> 201", igItemRes.status, 201);
  const igItemId = igItemRes.data.id;
  const enqIg = await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "publish_calendar_item", payload: { itemId: igItemId } } });
  eq("Enqueue instagram publish job -> 202", enqIg.status, 202);
  const igFinal = await pollJobStatus(A, { sess: adminSess }, String(enqIg.data.jobId));
  check("Instagram job completes with honest outcome='failed' (no fake publish)", igFinal.data.state === "completed" && igFinal.data.returnvalue?.outcome === "failed" && Boolean(igFinal.data.returnvalue?.error), igFinal.data.returnvalue);
  const igDb = await sql`select status, last_error from calendar_items where id = ${igItemId}`;
  check("Postgres instagram item status='failed' and last_error populated", igDb[0].status === "failed" && typeof igDb[0].last_error === "string" && igDb[0].last_error.length > 0, igDb[0]);
  const igAttempt = await sql`select status from publishing_attempts where calendar_item_id = ${igItemId}`;
  eq("publishing_attempts row for failed item is 'failed'", igAttempt[0]?.status, "failed");

  // 6c. publish_due_calendar via queue (sandbox TikTok account due now)
  const ttItemRes = await req(A, "POST", "/api/calendar", {
    sess: ownerSess,
    body: { workspaceId: W.lumina, date: today, time: "00:00", channel: "tiktok", kind: "organic", title: "BullMQ due TikTok sandbox publish", status: "scheduled" },
  });
  eq("Owner creates due scheduled tiktok calendar item -> 201", ttItemRes.status, 201);
  const ttItemId = ttItemRes.data.id;
  const enqDue = await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "publish_due_calendar", payload: {} } });
  eq("Enqueue publish_due_calendar -> 202", enqDue.status, 202);
  const dueFinal = await pollJobStatus(A, { sess: adminSess }, String(enqDue.data.jobId));
  check("publish_due_calendar completed and published >= 1 due items", dueFinal.data.state === "completed" && dueFinal.data.returnvalue?.published >= 1, dueFinal.data.returnvalue);
  const ttDb = await sql`select status from calendar_items where id = ${ttItemId}`;
  eq("Due TikTok item marked published in Postgres by publishDueCalendarItems service", ttDb[0].status, "published");

  // 6d. expire_trials on scratch trial subscription only (seed trials untouched)
  await resetRateLimitKeys(BASE_PREFIX);
  const reg = await req(A, "POST", "/api/auth/register", {
    body: { name: "Redis Trial Owner", email: `redis-trial-${Date.now()}@example.test`, password: "password12345", role: "owner", company: "Redis Trial Co", plan: "growth" },
  });
  eq("Scratch owner registered via real POST /api/auth/register -> 201", reg.status, 201, reg.text.slice(0, 300));
  const scratchUserId = reg.data.id;
  const scratchWsRows = await sql`select w.id from workspaces w where w.owner_id = ${scratchUserId}`;
  const scratchWsId = scratchWsRows[0].id;
  await sql`update subscriptions set current_period_ends_at = now() - interval '1 day' where workspace_id = ${scratchWsId} and status = 'trialing'`;

  const enqExp = await req(A, "POST", "/api/admin/jobs/enqueue", { sess: adminSess, body: { job: "expire_trials", payload: {} } });
  eq("Enqueue expire_trials -> 202", enqExp.status, 202);
  const expFinal = await pollJobStatus(A, { sess: adminSess }, String(enqExp.data.jobId));
  check("expire_trials completed with expired >= 1 and skipped=false", expFinal.data.state === "completed" && expFinal.data.returnvalue?.expired >= 1 && expFinal.data.returnvalue?.skipped === false, expFinal.data.returnvalue);
  const scratchSub = await sql`select status from subscriptions where workspace_id = ${scratchWsId}`;
  eq("Scratch workspace subscription cancelled in Postgres", scratchSub[0].status, "cancelled");
  const seedSubs = await sql`select status from subscriptions where workspace_id in (${W.lumina}, ${W.north})`;
  check("Seed Lumina & NorthPeak trials (not yet due) remain trialing", seedSubs.every((s) => s.status === "trialing"), seedSubs);
  const trialNotif = await sql`select title, href from notifications where user_id = ${scratchUserId} and title = 'Trial ended'`;
  check("Trial-ended notification persisted for scratch owner", trialNotif.length === 1 && trialNotif[0].href === "/pricing", trialNotif);

  // 6e. reset_monthly_credits via CRON_SECRET Bearer on separate enqueuer instance (REDIS_JOBS_WORKER=false) consumed by worker on A/B
  await sql`update users set ai_credits_used = 4 where id = ${U.marcus}`;
  const CRON_TEST_SECRET = "redis-smoke-cron-secret-0123456789abcdef";
  const CRON_INST = await startInstance(PORT_TMP, { CRON_SECRET: CRON_TEST_SECRET, REDIS_JOBS_WORKER: "false" }, "cron-bearer");
  const cronBase = CRON_INST.base;
  eq("Wrong Bearer token on cron enqueue -> 401", (await req(cronBase, "POST", "/api/admin/jobs/enqueue", { rawAuth: "Bearer wrong-token", body: { job: "reset_monthly_credits", payload: {} } })).status, 401);
  const enqCron = await req(cronBase, "POST", "/api/admin/jobs/enqueue", { rawAuth: `Bearer ${CRON_TEST_SECRET}`, body: { job: "reset_monthly_credits", payload: {} } });
  eq("CRON_SECRET Bearer enqueue works without cookies/CSRF -> 202", enqCron.status, 202);
  const cronJobId = String(enqCron.data.jobId);
  const cronFinal = await pollJobStatus(cronBase, { rawAuth: `Bearer ${CRON_TEST_SECRET}` }, cronJobId);
  check("reset_monthly_credits job executed by another instance's Redis worker (state=completed, reset>=1)", cronFinal.data.state === "completed" && cronFinal.data.returnvalue?.reset >= 1, cronFinal.data.returnvalue);
  const marcusAfterReset = await sql`select ai_credits_used from users where id = ${U.marcus}`;
  eq("Marcus ai_credits_used reset to 0 by cross-instance BullMQ worker", marcusAfterReset[0].ai_credits_used, 0);
  await stopInstance(PORT_TMP);
  check(`Cron instance on ${PORT_TMP} stopped cleanly`, !(await portListening(PORT_TMP)));

  console.log("== 7. Redis failure resilience (never touching Docker Redis container) ==");
  // 7a. Unreachable Redis on 127.0.0.1:6399 -> Postgres cache fallback + local rate-limit fallback (limits never disabled)
  const DOWN_A = await startInstance(PORT_TMP, { REDIS_URL: "redis://127.0.0.1:6399", REDIS_KEY_PREFIX: DOWN_PREFIX, REDIS_JOBS_WORKER: "false" }, "redis-down");
  const downBase = DOWN_A.base;
  const t0 = Date.now();
  const dirDown1 = await req(downBase, "GET", "/api/public/freelancers");
  const tFirst = Date.now() - t0;
  const t1 = Date.now();
  const dirDown2 = await req(downBase, "GET", "/api/public/freelancers");
  const tSecond = Date.now() - t1;
  check("With Redis unreachable, public directory still serves real Postgres data (200, 2 freelancers)", dirDown1.status === 200 && Array.isArray(dirDown1.data) && dirDown1.data.length === 2 && dirDown2.data.length === 2);
  check(`Postgres fallback responds promptly without hanging (first=${tFirst}ms, second=${tSecond}ms < 2500ms)`, tFirst < 2500 && tSecond < 2500);

  const ipFallback = { "x-forwarded-for": "198.51.100.42" };
  let fb20ok = true;
  for (let i = 0; i < 20; i++) {
    const r = await req(downBase, "POST", "/api/auth/login", { body: { email: "owner@rawijli.com", password: `wrong-${i}` }, headers: ipFallback });
    if (r.status !== 401) fb20ok = false;
  }
  const fb21 = await req(downBase, "POST", "/api/auth/login", { body: { email: "owner@rawijli.com", password: "wrong-21" }, headers: ipFallback });
  check("With Redis down, local in-memory rate-limit fallback allows first 20 (401) and blocks 21st (429)", fb20ok && fb21.status === 429 && fb21.json?.code === "RATE_LIMITED", { fb20ok, status21: fb21.status });
  await stopInstance(PORT_TMP);
  check(`Redis-down instance on ${PORT_TMP} stopped cleanly`, !(await portListening(PORT_TMP)));

  // 7b. REDIS_URL="" explicitly -> Redis unconfigured (blocks .env.local REDIS_URL), jobs enqueue honestly returns 503 REDIS_UNAVAILABLE
  const NO_REDIS = await startInstance(PORT_TMP, { REDIS_URL: "", REDIS_JOBS_WORKER: "false" }, "no-redis");
  const noRedisBase = NO_REDIS.base;
  const dirNoRedis = await req(noRedisBase, "GET", "/api/public/freelancers");
  check("With REDIS_URL empty (unset), app still serves public directory from Postgres", dirNoRedis.status === 200 && Array.isArray(dirNoRedis.data) && dirNoRedis.data.length === 2);
  const adminNoRedis = await login(noRedisBase, "admin@rawijli.com");
  eq("Admin login still succeeds without Redis (local rate limiter)", adminNoRedis.status, 200);
  const enqNoRedis = await req(noRedisBase, "POST", "/api/admin/jobs/enqueue", { sess: adminNoRedis, body: { job: "expire_trials", payload: {} } });
  eq("POST enqueue without Redis -> 503 REDIS_UNAVAILABLE (never fakes queueing)", { status: enqNoRedis.status, code: enqNoRedis.json?.code }, { status: 503, code: "REDIS_UNAVAILABLE" });
  const statusNoRedis = await req(noRedisBase, "GET", "/api/admin/jobs/status/abc", { sess: adminNoRedis });
  eq("GET job status without Redis -> 503 REDIS_UNAVAILABLE", { status: statusNoRedis.status, code: statusNoRedis.json?.code }, { status: 503, code: "REDIS_UNAVAILABLE" });
  await stopInstance(PORT_TMP);
  check(`No-Redis instance on ${PORT_TMP} stopped cleanly`, !(await portListening(PORT_TMP)));

  console.log("== 7c. Global /api per-IP Redis rate limit (120/min) & security headers ==");
  const IP120 = (await startInstance(PORT_TMP, { REDIS_KEY_PREFIX: IP120_PREFIX, API_IP_RATE_LIMIT_PER_MIN: "120", API_RATE_LIMIT_PER_MIN: "0" }, "ip120")).base;
  const hdrCheckRes = await req(IP120, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.199" } });
  check(
    "Security headers present on /api responses (nosniff, HSTS, Permissions-Policy, Referrer-Policy)",
    hdrCheckRes.headers.get("x-content-type-options") === "nosniff" &&
      Boolean(hdrCheckRes.headers.get("strict-transport-security")) &&
      Boolean(hdrCheckRes.headers.get("permissions-policy")) &&
      hdrCheckRes.headers.get("referrer-policy") === "strict-origin-when-cross-origin",
    {
      cto: hdrCheckRes.headers.get("x-content-type-options"),
      hsts: hdrCheckRes.headers.get("strict-transport-security"),
      pp: hdrCheckRes.headers.get("permissions-policy"),
    },
  );
  // hdrCheckRes used 1 of 120 on IP 203.0.113.199; use a fresh IP 203.0.113.200 for exact 1..120 boundary
  const ip120Hdrs = { "x-forwarded-for": "203.0.113.200" };
  let first120All200 = true;
  for (let i = 0; i < 120; i++) {
    const r = await req(IP120, "GET", "/api/public/freelancers", { headers: ip120Hdrs });
    if (r.status !== 200) first120All200 = false;
  }
  check("Global /api limit allows first 120 requests/min from one IP on public endpoint", first120All200);
  const ip121 = await req(IP120, "GET", "/api/public/freelancers", { headers: { ...ip120Hdrs, cookie: "rawijli_session=forged-cookie-bypass-attempt" } });
  eq("121st request -> 429 RATE_LIMITED even with forged session cookie (IP limit not bypassed)", { status: ip121.status, code: ip121.json?.code }, { status: 429, code: "RATE_LIMITED" });
  check("Proxy 429 response includes Retry-After header and nosniff header", Number(ip121.headers.get("retry-after")) > 0 && ip121.headers.get("x-content-type-options") === "nosniff");
  const ipOther = await req(IP120, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.201" } });
  eq("Different source IP still gets 200 (per-IP bucket isolation)", ipOther.status, 200);
  const ip120Key = `${IP120_PREFIX}:ratelimit:api%3Aip%3A203.0.113.200`;
  check("Global IP rate counter stored in Redis with count >= 121 and TTL > 0", Number(await redis.get(ip120Key)) >= 121 && (await redis.ttl(ip120Key)) > 0);
  await stopInstance(PORT_TMP);
  check(`IP-120 instance on ${PORT_TMP} stopped cleanly`, !(await portListening(PORT_TMP)));

  console.log("== 7d. Spoofed X-Forwarded-For ignored when TRUSTED_PROXIES empty ==");
  const SPOOF = (await startInstance(PORT_TMP, { REDIS_KEY_PREFIX: SPOOF_PREFIX, TRUSTED_PROXIES: "", API_IP_RATE_LIMIT_PER_MIN: "3", API_RATE_LIMIT_PER_MIN: "0" }, "spoof")).base;
  const s1 = await req(SPOOF, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.1" } });
  const s2 = await req(SPOOF, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.2" } });
  const s3 = await req(SPOOF, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.3" } });
  check("First 3 requests pass even with varying XFF headers", [s1.status, s2.status, s3.status].every((s) => s === 200));
  const s4 = await req(SPOOF, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "203.0.113.4" } });
  eq("4th request with new spoofed XFF -> 429 (spoofed XFF ignored when TRUSTED_PROXIES='')", s4.status, 429);
  await stopInstance(PORT_TMP);
  check(`Spoof instance on ${PORT_TMP} stopped cleanly`, !(await portListening(PORT_TMP)));

  console.log("== 8. Isolation & non-interference checks ==");
  // Primary prefix keys must never have been touched/deleted by our test runs
  const primaryKeysAfter = new Set(await redis.keys("rawijli:*"));
  const missingPrimaryKeys = [...primaryKeysBefore].filter((k) => !primaryKeysAfter.has(k));
  // Version key could legitimately be added on primary if someone mutated via 3000 — never in this suite; cache keys expire in 60s so compare bull keys only for persistence
  const bullMetaExisted = primaryKeysBefore.has("rawijli:bull:rawijli-background-jobs:meta");
  check("Primary BullMQ Redis namespace untouched by test suites", !bullMetaExisted || primaryKeysAfter.has("rawijli:bull:rawijli-background-jobs:meta"), missingPrimaryKeys);
  const primaryCounts = await primarySql`select (select count(*)::int from users) as users, (select count(*)::int from workspaces) as workspaces, (select count(*)::int from calendar_items) as items, (select count(*)::int from chat_messages) as chats`;
  eq("Primary database rawijli_next row counts unchanged by test suites (before === after)", primaryCounts[0], primaryCountsBefore);
}

let exitCode = 0;
try {
  await runSuite();
} catch (err) {
  failures.push("FATAL: " + (err instanceof Error ? err.message : String(err)));
  console.error(err);
  exitCode = 1;
} finally {
  console.log("Cleaning up spawned test servers and test-only Redis keys...");
  for (const p of [PORT_A, PORT_B, PORT_TMP]) {
    await stopInstance(p).catch((e) => console.error("stopInstance error", p, e.message));
  }
  for (const h of liveChildren) {
    if (h.exitCode === null) {
      try { h.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }
  for (const prefix of ALL_TEST_PREFIXES) {
    try {
      const removed = await delKeysByPattern(`${prefix}:*`);
      console.log(`Cleaned ${removed} Redis keys for test prefix "${prefix}"`);
    } catch (e) {
      console.error("Redis cleanup error for prefix", prefix, e.message);
    }
  }
  // Final confirmation all primary app servers on 3000 and test ports clean
  for (const p of [PORT_A, PORT_B, PORT_TMP]) {
    const listening = await portListening(p);
    if (listening) {
      failures.push(`Port ${p} still listening after cleanup`);
      exitCode = 1;
    }
  }
  await sql.end({ timeout: 5 }).catch(() => {});
  await primarySql.end({ timeout: 5 }).catch(() => {});
  redis.disconnect();
}

console.log("\n===== REDIS SMOKE RESULT =====");
console.log(`passed: ${passed} failed: ${failures.length}`);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log(`\nREDIS_SMOKE_PASSED: ${passed} checks passed, 0 failed.`);
process.exit(exitCode);
