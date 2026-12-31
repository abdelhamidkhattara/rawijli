import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { closeTestSql, getTestSql, U, W, ROOT } from "../helpers/db";

const require = createRequire(import.meta.url);
const RedisMod = require("ioredis");
const Redis = RedisMod.default ?? RedisMod;

const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const TEST_DIST_DIR = ".next-vitest";
const PORTS = [3140, 3141, 3142, 3143, 3144, 3145];
const CRON_TEST_SECRET = "vitest-cron-secret-0123456789abcdef";
const TEST_SESSION_SECRET = "vitest-http-session-secret-0123456789abcdef";
const TEST_TOKEN_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const LOG_DIR = path.join(process.env.TEMP || "C:/Temp", "rawijli-vitest-http-logs");
fs.mkdirSync(LOG_DIR, { recursive: true });

const uploadedRelPaths: string[] = [];
const rateLimitPrefixes: string[] = [];
const trackedChildren = new Set<import("node:child_process").ChildProcess>();
const portOwners = new Map<number, import("node:child_process").ChildProcess>();

function testDbUrlPasswordless(): string {
  const u = new URL(process.env.DATABASE_URL!);
  u.password = "";
  return u.toString();
}

function buildServerEnv(port: number, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_DIST_DIR: TEST_DIST_DIR,
    DATABASE_URL: testDbUrlPasswordless(),
    PGPASSWORD: process.env.PGPASSWORD!,
    SESSION_SECRET: TEST_SESSION_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_TOKEN_KEY,
    CRON_SECRET: CRON_TEST_SECRET,
    APP_URL: `http://127.0.0.1:${port}`,
    APP_ENV: "testing",
    PAYMENT_PROVIDER: "sandbox",
    FILESYSTEM_DISK: "local",
    MAIL_MAILER: "log",
    REDIS_URL: process.env.REDIS_URL || "redis://127.0.0.1:16379",
    REDIS_KEY_PREFIX: `${process.env.RAWIJLI_VITEST_BASE_PREFIX}-http-shared`,
    REDIS_JOBS_WORKER: "false",
    API_RATE_LIMIT_PER_MIN: "0",
    API_IP_RATE_LIMIT_PER_MIN: "0",
    ...extra,
  };
  delete env.__NEXT_PROCESSED_ENV;
  return env;
}

async function portOpen(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = net.createConnection({ host: "127.0.0.1", port, timeout: 800 });
    s.on("connect", () => { s.destroy(); res(true); });
    s.on("error", () => { s.destroy(); res(false); });
    s.on("timeout", () => { s.destroy(); res(false); });
  });
}

function runCmdNoShell(command: string, args: string[], timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve) => {
    const c = spawn(command, args, { windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => { try { c.kill("SIGKILL"); } catch { /* ignore */ } }, timeoutMs);
    c.on("exit", () => { clearTimeout(timer); resolve(); });
    c.on("error", () => { clearTimeout(timer); resolve(); });
  });
}

async function killTree(pid: number) {
  await runCmdNoShell("taskkill.exe", ["/F", "/T", "/PID", String(pid)]);
}

async function stopPort(port: number) {
  const owned = portOwners.get(port);
  if (owned?.pid) {
    await killTree(owned.pid);
    portOwners.delete(port);
    trackedChildren.delete(owned);
  }
  // Also find any untracked listener on this test port via async netstat (never spawnSync inside worker)
  const netOut = await new Promise<string>((resolve) => {
    const c = spawn("netstat.exe", ["-ano"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    c.stdout?.on("data", (d) => { out += String(d); });
    c.on("exit", () => resolve(out));
    c.on("error", () => resolve(""));
  });
  const pids = new Set<string>();
  for (const line of netOut.split(/\r?\n/)) {
    if (!line.includes("LISTENING")) continue;
    const parts = line.trim().split(/\s+/);
    if ((parts[1] || "").endsWith(`:${port}`) && parts[parts.length - 1]) pids.add(parts[parts.length - 1]);
  }
  for (const pid of pids) {
    if (pid !== "0") await killTree(Number(pid));
  }
  for (let i = 0; i < 80; i++) {
    if (!(await portOpen(port))) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Port ${port} failed to close after cleanup`);
}

async function runNodeProcess(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 600_000, shell = false) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env, shell, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => { stdout += String(d); });
    child.stderr?.on("data", (d) => { stderr += String(d); });
    const timer = setTimeout(() => {
      try { spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" }); } catch { /* ignore */ }
      reject(new Error("Child process timed out after " + timeoutMs + "ms"));
    }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("exit", (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
  });
}

async function startServer(port: number, extraEnv: Record<string, string> = {}) {
  await stopPort(port);
  const base = `http://127.0.0.1:${port}`;
  const logPath = path.join(LOG_DIR, `server-${port}-${Date.now()}.log`);
  const fd = fs.openSync(logPath, "w");
  const child = spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: buildServerEnv(port, extraEnv),
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  fs.closeSync(fd);
  trackedChildren.add(child);
  portOwners.set(port, child);

  const t0 = Date.now();
  while (Date.now() - t0 < 60_000) {
    if (child.exitCode !== null) {
      throw new Error(`Test server on ${port} exited early: ` + fs.readFileSync(logPath, "utf8").slice(-1500));
    }
    try {
      const r = await fetch(`${base}/up`, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return base;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server on ${port} failed to become ready: ` + fs.readFileSync(logPath, "utf8").slice(-1500));
}

async function httpReq(base: string, method: string, urlPath: string, opts: {
  token?: string;
  csrf?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
} = {}) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.cookie = `rawijli_session=${opts.token}`;
  if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
  let body: string | FormData | undefined;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
    headers["content-type"] = headers["content-type"] || "application/json";
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  const res = await fetch(base + urlPath, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function loginHttp(base: string, email: string, password = "password") {
  const r = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const cookies = r.headers.getSetCookie();
  const sc = cookies.find((c) => c.startsWith("rawijli_session="));
  const token = sc ? sc.split(";")[0].slice("rawijli_session=".length) : "";
  const j = (await r.json()) as { data?: { csrfToken?: string } };
  return { status: r.status, token, csrf: j.data?.csrfToken || "", setCookies: cookies, json: j };
}

describe("real HTTP security, auth, CSRF, cron, uploads and global Redis rate limits (isolated .next-vitest build)", () => {
  beforeAll(async () => {
    // Build into isolated .next-vitest directory — NEVER touches .next of running production app on port 3000.
    const r = await runNodeProcess(
      process.execPath,
      [NEXT_BIN, "build", "--webpack"],
      { ...buildServerEnv(3140), NEXT_DIST_DIR: TEST_DIST_DIR },
      600_000,
    );
    if (r.status !== 0) {
      throw new Error("Isolated .next-vitest build failed:\n" + (r.stdout + r.stderr).slice(-4000));
    }

    await startServer(3140);
    await startServer(3141);
  }, 600_000);

  afterAll(async () => {
    for (const p of PORTS) {
      await stopPort(p).catch(() => {});
    }
    for (const c of trackedChildren) {
      if (c.pid && c.exitCode === null) await killTree(c.pid).catch(() => {});
    }
    trackedChildren.clear();

    // Clean DB rows + uploaded files created by HTTP tests on rawijli_next_test
    try {
      const sql = getTestSql();
      await sql`delete from creatives where title = 'HTTP upload security test'`;
    } catch { /* ignore */ }
    for (const rel of uploadedRelPaths) {
      await fsp.unlink(path.join(ROOT, "public", "uploads", rel.replace(/^\/uploads\//, ""))).catch(() => {});
    }

    // Clean rate-limit test Redis prefixes (scoped strictly to this Vitest base prefix)
    const redis = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:16379");
    redis.on("error", () => {});
    for (const prefix of rateLimitPrefixes) {
      let cursor = "0";
      do {
        const [next, keys] = (await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200)) as [string, string[]];
        cursor = next;
        if (keys.length) await redis.unlink(...keys);
      } while (cursor !== "0");
    }
    redis.disconnect();
    await closeTestSql();
  });

  it("authenticates with real cookies (rawijli_session + rawijli_token), rejects wrong password 401, and shares/revokes sessions via PostgreSQL across instances", async () => {
    const bad = await loginHttp("http://127.0.0.1:3140", "owner@rawijli.com", "wrong-pass");
    expect(bad.status).toBe(401);

    const owner = await loginHttp("http://127.0.0.1:3140", "owner@rawijli.com");
    expect(owner.status).toBe(200);
    expect(owner.token).toBeTruthy();
    expect(owner.csrf).toBeTruthy();
    expect(owner.setCookies.some((c) => c.startsWith("rawijli_session=") && /HttpOnly/i.test(c))).toBe(true);
    expect(owner.setCookies.some((c) => c.startsWith("rawijli_token="))).toBe(true);

    // Second server instance (3141) accepts the session immediately via shared PostgreSQL sessions table
    const meOther = await httpReq("http://127.0.0.1:3141", "GET", "/api/auth/me", { token: owner.token });
    expect(meOther.status).toBe(200);
    expect((meOther.json?.data as { email?: string })?.email).toBe("owner@rawijli.com");

    // Delete session row directly in PostgreSQL -> immediate revocation on BOTH instances (sessions not cached)
    const tokenHash = crypto.createHash("sha256").update(owner.token).digest("hex");
    const sql = getTestSql();
    await sql`delete from sessions where token_hash = ${tokenHash}`;
    expect((await httpReq("http://127.0.0.1:3140", "GET", "/api/auth/me", { token: owner.token })).status).toBe(401);
    expect((await httpReq("http://127.0.0.1:3141", "GET", "/api/auth/me", { token: owner.token })).status).toBe(401);
  });

  it("enforces CSRF x-csrf-token on cookie-authenticated mutations (missing/wrong -> 403, valid -> 200)", async () => {
    const leila = await loginHttp("http://127.0.0.1:3140", "freelancer@rawijli.com");
    expect(leila.status).toBe(200);

    const noCsrf = await httpReq("http://127.0.0.1:3140", "PATCH", "/api/profile", { token: leila.token, body: { headline: "CSRF probe" } });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.json?.code).toBe("FORBIDDEN");

    const wrongCsrf = await httpReq("http://127.0.0.1:3140", "PATCH", "/api/profile", { token: leila.token, csrf: "invalid-csrf", body: { headline: "CSRF probe" } });
    expect(wrongCsrf.status).toBe(403);

    const okRes = await httpReq("http://127.0.0.1:3140", "PATCH", "/api/profile", { token: leila.token, csrf: leila.csrf, body: { headline: "CSRF verified update" } });
    expect(okRes.status).toBe(200);

    // Restore seed headline cleanly
    const restore = await httpReq("http://127.0.0.1:3140", "PATCH", "/api/profile", {
      token: leila.token,
      csrf: leila.csrf,
      body: { headline: "Senior media buyer · Meta & TikTok" },
    });
    expect(restore.status).toBe(200);
  });

  it("enforces role & workspace isolation over HTTP and returns security headers without x-powered-by", async () => {
    const marcus = await loginHttp("http://127.0.0.1:3141", "marcus@northpeak.fit");
    expect(marcus.status).toBe(200);

    expect((await httpReq("http://127.0.0.1:3141", "GET", `/api/calendar?workspaceId=${W.lumina}`, { token: marcus.token })).status).toBe(403);
    expect((await httpReq("http://127.0.0.1:3141", "GET", `/api/calendar?workspaceId=${W.north}`, { token: marcus.token })).status).toBe(200);
    expect((await httpReq("http://127.0.0.1:3141", "GET", "/api/auth/me")).status).toBe(401);

    const pub = await httpReq("http://127.0.0.1:3140", "GET", "/api/public/freelancers");
    expect(pub.status).toBe(200);
    expect(Array.isArray(pub.json?.data)).toBe(true);
    expect(pub.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pub.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(pub.headers.get("x-powered-by")).toBeNull();
    expect(pub.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(pub.headers.get("strict-transport-security")).toBeTruthy();
    expect(pub.headers.get("permissions-policy")).toContain("camera=()");
  });

  it("secures the 5 cron endpoints with CRON_SECRET or admin+CSRF, and scheduler CLI runs real jobs without exposing secrets", async () => {
    const base = "http://127.0.0.1:3140";
    const paths = [
      "/api/admin/calendar/publish-due",
      "/api/admin/integrations/sync",
      "/api/admin/integrations/tokens/refresh",
      "/api/admin/subscriptions/expire-trials",
      "/api/admin/ai/credits/reset-monthly",
    ];

    for (const p of paths) {
      expect((await httpReq(base, "POST", p, { body: {} })).status).toBe(401);
      expect((await httpReq(base, "POST", p, { body: {}, headers: { authorization: "Bearer wrong-secret" } })).status).toBe(401);
      const okBearer = await httpReq(base, "POST", p, { body: {}, headers: { authorization: `Bearer ${CRON_TEST_SECRET}` } });
      expect(okBearer.status).toBe(200);
      expect(okBearer.json?.data).toBeTruthy();
    }

    // Non-admin with CSRF still 403; admin without CSRF 403
    const owner = await loginHttp(base, "owner@rawijli.com");
    expect((await httpReq(base, "POST", paths[0], { token: owner.token, csrf: owner.csrf, body: {} })).status).toBe(403);
    const admin = await loginHttp(base, "admin@rawijli.com");
    expect((await httpReq(base, "POST", paths[0], { token: admin.token, body: {} })).status).toBe(403);
    expect((await httpReq(base, "POST", paths[0], { token: admin.token, csrf: admin.csrf, body: {} })).status).toBe(200);

    // Scheduler CLI subprocess: real child process run with CRON_SECRET in env only (never on command line)
    const cliEnv: NodeJS.ProcessEnv = { ...process.env, CRON_SECRET: CRON_TEST_SECRET, CRON_BASE_URL: base, APP_URL: base };
    const run = await runNodeProcess(process.execPath, ["scripts/scheduler.mjs", "--once", "publish-due"], cliEnv, 60_000);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('"event":"cron_ok"');
    expect(run.stdout + run.stderr).not.toContain(CRON_TEST_SECRET);

    // Scheduler refuses to run without CRON_SECRET
    const noSecret = await runNodeProcess(process.execPath, ["scripts/scheduler.mjs", "--once", "publish-due"], { ...cliEnv, CRON_SECRET: "" }, 60_000);
    expect(noSecret.status).not.toBe(0);
    expect(noSecret.stderr).toContain("CRON_SECRET");
  });

  it("validates JSON bodies over HTTP (malformed -> 400, oversized >1MiB -> 413) and path traversal on /uploads & /storage is blocked", async () => {
    const base = "http://127.0.0.1:3140";
    const badJson = await httpReq(base, "POST", "/api/auth/login", { rawBody: "{broken-json" });
    expect(badJson.status).toBe(400);
    expect(badJson.json?.code).toBe("BAD_REQUEST");

    const oversized = await httpReq(base, "POST", "/api/auth/login", { rawBody: JSON.stringify({ email: "a@b.co", password: "x".repeat(1_100_000) }) });
    expect(oversized.status).toBe(413);
    expect(oversized.json?.code).toBe("VALIDATION_ERROR");

    for (const p of ["/uploads/..%2f..%2fpackage.json", "/storage/..%2f..%2fpackage.json"]) {
      const r = await httpReq(base, "GET", p);
      expect([400, 404]).toContain(r.status);
      expect(r.text).not.toContain('"bcryptjs"');
    }
  });

  it("uploads validated files to persistent local storage and serves exact bytes via both /uploads and /storage URLs", async () => {
    const base = "http://127.0.0.1:3140";
    const owner = await loginHttp(base, "owner@rawijli.com");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

    const form = new FormData();
    form.append("workspaceId", W.lumina);
    form.append("title", "HTTP upload security test");
    form.append("platform", "instagram");
    form.append("file", new File([png], "sample.png", { type: "image/png" }));
    const res = await fetch(`${base}/api/creatives`, {
      method: "POST",
      headers: { cookie: `rawijli_session=${owner.token}`, "x-csrf-token": owner.csrf },
      body: form,
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { path: string } };
    uploadedRelPaths.push(json.data.path);
    expect(json.data.path.startsWith("/uploads/creatives/")).toBe(true);
    expect(json.data.path.endsWith(".png")).toBe(true);

    // Both canonical and legacy alias URLs serve exact bytes without auth (unguessable UUID path)
    const u1 = await fetch(`${base}${json.data.path}`);
    const u2 = await fetch(`${base}${json.data.path.replace("/uploads/", "/storage/")}`);
    expect(u1.status).toBe(200);
    expect(u2.status).toBe(200);
    expect(Buffer.from(await u1.arrayBuffer()).equals(png)).toBe(true);
    expect(Buffer.from(await u2.arrayBuffer()).equals(png)).toBe(true);
    expect(u1.headers.get("content-type")).toContain("image/png");

    // Invalid file type rejected with 422 (creatives only allow image/video)
    const badForm = new FormData();
    badForm.append("workspaceId", W.lumina);
    badForm.append("title", "HTTP upload security test");
    badForm.append("file", new File([Buffer.from("plain")], "notes.txt", { type: "text/plain" }));
    const badRes = await fetch(`${base}/api/creatives`, {
      method: "POST",
      headers: { cookie: `rawijli_session=${owner.token}`, "x-csrf-token": owner.csrf },
      body: badForm,
    });
    expect(badRes.status).toBe(422);
  });

  it("enforces global 120/min per-IP limit in proxy across TWO server processes via Redis (121st -> 429 JSON + Retry-After)", async () => {
    const prefix = `${process.env.RAWIJLI_VITEST_BASE_PREFIX}-ip120`;
    rateLimitPrefixes.push(prefix);
    const b1 = await startServer(3142, { REDIS_KEY_PREFIX: prefix, API_IP_RATE_LIMIT_PER_MIN: "120", API_RATE_LIMIT_PER_MIN: "0" });
    const b2 = await startServer(3143, { REDIS_KEY_PREFIX: prefix, API_IP_RATE_LIMIT_PER_MIN: "120", API_RATE_LIMIT_PER_MIN: "0" });
    try {
      const ipHdr = { "x-forwarded-for": "198.51.100.50" };
      for (let i = 0; i < 60; i++) {
        expect((await httpReq(b1, "GET", "/api/public/freelancers", { headers: ipHdr })).status).toBe(200);
      }
      for (let i = 0; i < 60; i++) {
        expect((await httpReq(b2, "GET", "/api/public/freelancers", { headers: ipHdr })).status).toBe(200);
      }
      // 121st across the two processes
      const r121 = await httpReq(b2, "GET", "/api/public/freelancers", { headers: ipHdr });
      expect(r121.status).toBe(429);
      expect(r121.json).toMatchObject({ message: "Too many requests", code: "RATE_LIMITED" });
      expect(Number(r121.headers.get("retry-after"))).toBeGreaterThan(0);
      // Other IP unaffected
      expect((await httpReq(b2, "GET", "/api/public/freelancers", { headers: { "x-forwarded-for": "198.51.100.51" } })).status).toBe(200);
    } finally {
      await stopPort(3142);
      await stopPort(3143);
    }
  });

  it("payment webhook ingress returns honest non-2xx (never fake 200) and stores zero events when no provider integrated", async () => {
    const base = "http://127.0.0.1:3140";
    const sql = getTestSql();
    const beforeCount = Number((await sql`select count(*)::int as c from payment_webhook_events`)[0].c);

    const rStripe = await httpReq(base, "POST", "/api/webhooks/payments/stripe", { body: { id: "evt_fake", type: "charge.succeeded" } });
    expect(rStripe.status).toBe(503);
    expect(rStripe.json?.code).toBe("PAYMENT_PROVIDER_UNAVAILABLE");

    const rSandbox = await httpReq(base, "POST", "/api/webhooks/payments/sandbox", { body: { id: "evt_sandbox" } });
    expect(rSandbox.status).toBe(503);

    const rBadSlug = await httpReq(base, "POST", "/api/webhooks/payments/a", { body: {} });
    expect(rBadSlug.status).toBe(404);

    const rBig = await httpReq(base, "POST", "/api/webhooks/payments/stripe", { rawBody: '{"pad":"' + "x".repeat(270000) + '"}' });
    expect(rBig.status).toBe(413);

    const afterCount = Number((await sql`select count(*)::int as c from payment_webhook_events`)[0].c);
    expect(afterCount).toBe(beforeCount); // zero webhook rows persisted on rejected calls
  });

  it("APP_ENV=production with PAYMENT_PROVIDER=sandbox refuses sandbox payments over HTTP (503 + zero orphan rows)", async () => {
    const prefix = `${process.env.RAWIJLI_VITEST_BASE_PREFIX}-prod-sandbox`;
    rateLimitPrefixes.push(prefix);
    const b = await startServer(3145, { APP_ENV: "production", PAYMENT_PROVIDER: "sandbox", REDIS_KEY_PREFIX: prefix, API_RATE_LIMIT_PER_MIN: "0", API_IP_RATE_LIMIT_PER_MIN: "0" });
    try {
      const sql = getTestSql();
      const usersBefore = Number((await sql`select count(*)::int as c from users`)[0].c);
      const wsBefore = Number((await sql`select count(*)::int as c from workspaces`)[0].c);

      const reg = await httpReq(b, "POST", "/api/auth/register", {
        body: { name: "Prod Sandbox Block", email: `prod-sandbox-${Date.now()}@example.test`, password: "password12345", role: "owner", plan: "growth" },
      });
      expect(reg.status).toBe(503);
      expect(reg.json?.code).toBe("PAYMENT_PROVIDER_UNAVAILABLE");
      expect((await sql`select count(*)::int as c from users`)[0].c).toBe(usersBefore);
      expect((await sql`select count(*)::int as c from workspaces`)[0].c).toBe(wsBefore);

      // Admin can still log in and check truthful payment status (login itself is sandbox-free)
      const admin = await loginHttp(b, "admin@rawijli.com");
      expect(admin.status).toBe(200);
      const st = await httpReq(b, "GET", "/api/payments/status", { token: admin.token });
      expect(st.status).toBe(200);
      expect(st.json?.data).toMatchObject({ provider: "sandbox", isSandbox: false, livePaymentsActive: false, realEscrowActive: false, sandboxAllowed: false });
    } finally {
      await stopPort(3145);
    }
  });

  it("enforces legacy global 120/min per verified user.id across changing client IPs (120 pass -> 121st 429, other user unaffected)", async () => {
    const prefix = `${process.env.RAWIJLI_VITEST_BASE_PREFIX}-user120`;
    rateLimitPrefixes.push(prefix);
    const b = await startServer(3144, { REDIS_KEY_PREFIX: prefix, API_IP_RATE_LIMIT_PER_MIN: "0", API_RATE_LIMIT_PER_MIN: "120" });
    try {
      const owner = await loginHttp(b, "owner@rawijli.com");
      expect(owner.status).toBe(200);

      // Vary X-Forwarded-For on every request: per-user limit keyed by user.id still applies!
      for (let i = 0; i < 120; i++) {
        const r = await httpReq(b, "POST", "/api/calendar", {
          token: owner.token,
          csrf: owner.csrf,
          body: {}, // passes requireAuth (rate limit) then fails Zod body validation -> 422 (zero rows created)
          headers: { "x-forwarded-for": `10.99.${Math.floor(i / 250)}.${(i % 250) + 1}` },
        });
        expect(r.status).toBe(422);
      }
      const redisCheck = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:16379");
      const counterBefore121 = await redisCheck.get(`${prefix}:ratelimit:api%3A${U.owner}`);
      redisCheck.disconnect();
      expect(Number(counterBefore121)).toBe(120);

      const r121 = await httpReq(b, "POST", "/api/calendar", {
        token: owner.token,
        csrf: owner.csrf,
        body: {},
        headers: { "x-forwarded-for": "10.99.99.99" },
      });
      expect(r121.status).toBe(429);
      expect(r121.json?.code).toBe("RATE_LIMITED");

      // Different user.id has an independent 120/min bucket
      const leila = await loginHttp(b, "freelancer@rawijli.com");
      const leilaRes = await httpReq(b, "POST", "/api/calendar", { token: leila.token, csrf: leila.csrf, body: {} });
      expect(leilaRes.status).toBe(422);
    } finally {
      await stopPort(3144);
    }
  });
});
