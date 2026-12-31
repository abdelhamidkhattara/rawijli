/**
 * Cross-platform scheduler for Rawijli's 5 existing cron HTTP endpoints (legacy cadences).
 *
 * Modes:
 *   node scripts/scheduler.mjs                         # long-running scheduler daemon (needs CRON_SECRET in env)
 *   node scripts/scheduler.mjs --once <jobKey>          # run one job once via HTTP + CRON_SECRET; exits non-zero on failure
 *   node scripts/scheduler.mjs --jobs=a,b               # run only specific jobs in daemon mode
 *
 * Security & reliability:
 * - CRON_SECRET is read from process.env and sent ONLY in the Authorization header — never on argv or in logs.
 * - Uses explicit CRON_BASE_URL / APP_URL (defaults to http://127.0.0.1:3000). Set explicit 127.0.0.1 URL for local cron.
 * - In-process non-overlap guard per job + server-side Postgres withoutOverlapping advisory locks.
 * - HTTP timeouts via AbortSignal.timeout (CRON_HTTP_TIMEOUT_MS, default 120000ms). Non-2xx responses logged as errors.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEDULED_JOBS, nextCronOccurrence } from "../src/shared/cron-schedule.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadDotEnvLocalIfNeeded() {
  // Populate CRON_SECRET / APP_URL from .env.local ONLY for keys not already defined in process.env.
  // Never overrides explicit process env and never prints values.
  const envPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return;
  try {
    const text = fs.readFileSync(envPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (!m) continue;
      const [, k, v] = m;
      if (typeof process.env[k] === "undefined") process.env[k] = v;
    }
  } catch {
    // ignore read errors
  }
}

function out(event, meta = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), component: "cron-scheduler", event, ...meta });
  if (event === "cron_error" || event === "cron_overlap_skipped") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

function baseUrl() {
  const raw = (process.env.CRON_BASE_URL || process.env.APP_URL || "http://127.0.0.1:3000").trim();
  return raw.replace(/\/+$/, "");
}

function httpTimeoutMs() {
  const n = Number(process.env.CRON_HTTP_TIMEOUT_MS || 120_000);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 120_000;
}

export async function runJobOnce(jobKey) {
  const job = SCHEDULED_JOBS.find((j) => j.key === jobKey || (jobKey === "sync" && j.key === "sync-accounts"));
  if (!job) throw new Error(`Unknown scheduled job "${jobKey}". Valid keys: ${SCHEDULED_JOBS.map((j) => j.key).join(", ")}`);
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) throw new Error("CRON_SECRET is required in environment (refusing to run scheduled jobs unauthenticated)");

  const url = `${baseUrl()}${job.path}`;
  const started = Date.now();
  out("cron_start", { job: job.key, path: job.path });
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        connection: "close",
      },
      body: "{}",
      signal: AbortSignal.timeout(httpTimeoutMs()),
    });
    const text = await res.text();
    let summary = null;
    try {
      const parsed = JSON.parse(text);
      summary = parsed?.data ?? null;
    } catch { /* non-JSON error body */ }
    const durationMs = Date.now() - started;
    if (!res.ok) {
      out("cron_error", { job: job.key, status: res.status, durationMs, detail: text.slice(0, 300) });
      return { ok: false, status: res.status };
    }
    out("cron_ok", { job: job.key, status: res.status, durationMs, skipped: Boolean(summary && summary.skipped === true) });
    return { ok: true, status: res.status, data: summary };
  } catch (err) {
    const durationMs = Date.now() - started;
    out("cron_error", { job: job.key, durationMs, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
    return { ok: false, status: 0 };
  }
}

async function main() {
  loadDotEnvLocalIfNeeded();
  const args = process.argv.slice(2);
  const onceIdx = args.indexOf("--once");
  if (onceIdx >= 0) {
    const key = args[onceIdx + 1];
    if (!key) {
      console.error("Usage: node scripts/scheduler.mjs --once <jobKey>");
      process.exit(2);
    }
    const result = await runJobOnce(key);
    // Natural exit via exitCode lets undici sockets close cleanly on Windows (avoids libuv UV_HANDLE_CLOSING abort).
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) {
    console.error("CRON_SECRET is required to run the scheduler daemon. Set it in environment (e.g. root-only /etc/rawijli/env or systemd EnvironmentFile).");
    process.exitCode = 2;
    return;
  }

  const tz = process.env.CRON_TIMEZONE || "UTC";
  const jobsArg = args.find((a) => a.startsWith("--jobs="));
  const only = jobsArg ? new Set(jobsArg.slice("--jobs=".length).split(",").map((s) => s.trim())) : null;
  const jobs = SCHEDULED_JOBS.filter((j) => !only || only.has(j.key));

  out("scheduler_started", { timeZone: tz, jobs: jobs.map((j) => ({ key: j.key, cron: j.cron })), baseUrl: baseUrl() });

  const running = new Set();
  const timers = [];
  let shuttingDown = false;

  const trigger = async (job) => {
    if (shuttingDown) return;
    if (running.has(job.key)) {
      out("cron_overlap_skipped", { job: job.key });
      return;
    }
    running.add(job.key);
    try {
      await runJobOnce(job.key);
    } finally {
      running.delete(job.key);
    }
  };

  for (const job of jobs) {
    const scheduleNext = () => {
      if (shuttingDown) return;
      const next = nextCronOccurrence(job.cron, new Date(), tz);
      const delay = Math.max(250, next.getTime() - Date.now());
      const t = setTimeout(async () => {
        await trigger(job);
        scheduleNext();
      }, delay);
      t.unref?.();
      // Keep process alive via ref on primary scheduler timer chain:
      t.ref?.();
      timers.push(t);
      out("job_scheduled", { job: job.key, nextRunAt: next.toISOString() });
    };
    scheduleNext();
  }

  // Keep Node event loop alive with a persistent interval (also prunes finished timer handles periodically).
  const keepAlive = setInterval(() => {}, 60_000);
  timers.push(keepAlive);

  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    out("scheduler_stopping", { signal: sig });
    for (const t of timers) clearTimeout(t);
    clearInterval(keepAlive);
    process.exitCode = 0;
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
