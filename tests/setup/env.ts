/**
 * Per-worker Vitest environment setup — runs BEFORE any test module imports server code.
 * Hard safety guarantee: forces DATABASE_URL to an isolated test database (never .env.local's primary rawijli_next)
 * and assigns an isolated Redis key prefix. Never logs passwords or secrets.
 */
import fs from "node:fs";
import path from "node:path";
import { assertSafeTestDatabaseUrl } from "../../scripts/test-db-guard.mjs";

const ROOT = process.cwd();
const envLocalPath = path.join(ROOT, ".env.local");

function readEnvLocalMap(): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(envLocalPath)) return out;
  for (const line of fs.readFileSync(envLocalPath, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const local = readEnvLocalMap();

// Resolve target test DB URL from TEST_DATABASE_URL ONLY (ignore ambient DATABASE_URL which may point to primary!)
const requestedTestUrl = process.env.TEST_DATABASE_URL?.trim() || "postgresql://postgres@127.0.0.1:5432/rawijli_next_test";
const parsed = new URL(requestedTestUrl);
const urlPassword = decodeURIComponent(parsed.password || "");
parsed.password = "";
const safeDbUrl = parsed.toString();

assertSafeTestDatabaseUrl(safeDbUrl);
const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
if (dbName !== "rawijli_next_test") {
  throw new Error(`[vitest safety] Tests are hard-locked to database "rawijli_next_test" (got "${dbName}"). Refusing to run.`);
}

process.env.DATABASE_URL = safeDbUrl;
process.env.PGPASSWORD = process.env.TEST_DATABASE_PASSWORD || process.env.PGPASSWORD || urlPassword || (() => {
  if (!local.DATABASE_URL) return "";
  return decodeURIComponent(new URL(local.DATABASE_URL).password || "");
})();

if (!process.env.PGPASSWORD) {
  throw new Error("[vitest safety] Database password missing. Set PGPASSWORD or TEST_DATABASE_PASSWORD in environment.");
}

// Redis URL for tests — never let .env.local overwrite after our explicit set.
process.env.REDIS_URL = process.env.TEST_REDIS_URL || process.env.REDIS_URL || local.REDIS_URL || "redis://127.0.0.1:16379";

const basePrefix =
  process.env.RAWIJLI_VITEST_BASE_PREFIX && process.env.RAWIJLI_VITEST_BASE_PREFIX.startsWith("rawijli-test-")
    ? process.env.RAWIJLI_VITEST_BASE_PREFIX
    : `rawijli-test-vitest-${process.pid}-${Date.now()}`;
process.env.RAWIJLI_VITEST_BASE_PREFIX = basePrefix;
process.env.REDIS_KEY_PREFIX = `${basePrefix}-w${process.pid}`;

// Test-only secrets (never real .env.local secrets).
process.env.SESSION_SECRET = "vitest-session-secret-0123456789abcdef-rawijli-tests";
process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.CRON_SECRET = "";
process.env.PAYMENT_PROVIDER = "sandbox";
process.env.APP_ENV = "testing";
process.env.FILESYSTEM_DISK = "local";
process.env.MAIL_MAILER = "log";
delete process.env.NOTIFICATION_MAIL_PROVIDER;
process.env.PUBLIC_CACHE_TTL_SECONDS = "60";

// In-process service tests default global throttles off; HTTP limit tests configure explicit values on their servers.
process.env.API_RATE_LIMIT_PER_MIN = "0";
process.env.API_IP_RATE_LIMIT_PER_MIN = "0";
