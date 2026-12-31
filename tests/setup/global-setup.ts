/**
 * Vitest globalSetup (runs once in main process before any worker starts):
 * - Ensures isolated test DB `rawijli_next_test` exists/migrated on local PostgreSQL 5432 (drizzle-kit migrate).
 * - Seeds clean baseline fixtures on `rawijli_next_test` (guarded).
 * - Records primary DB `rawijli_next` user count and verifies at teardown it did NOT change.
 * - Cleans all Redis keys created under this run's `rawijli-test-vitest-*` namespace via SCAN + UNLINK.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import postgres from "postgres";
import { assertSafeTestDatabaseUrl } from "../../scripts/test-db-guard.mjs";

const require = createRequire(import.meta.url);
const RedisMod = require("ioredis");
const Redis = RedisMod.default ?? RedisMod;

export default async function setup(): Promise<() => Promise<void>> {
  const root = process.cwd();
  const envLocalText = fs.existsSync(path.join(root, ".env.local")) ? fs.readFileSync(path.join(root, ".env.local"), "utf8") : "";
  const localEnv: Record<string, string> = {};
  for (const line of envLocalText.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) localEnv[m[1]] = m[2];
  }

  const localUrl = localEnv.DATABASE_URL ? new URL(localEnv.DATABASE_URL) : null;
  const pw = process.env.TEST_DATABASE_PASSWORD || process.env.PGPASSWORD || (localUrl ? decodeURIComponent(localUrl.password) : "");
  if (!pw) throw new Error("[vitest globalSetup] PostgreSQL password missing (set PGPASSWORD or TEST_DATABASE_PASSWORD).");

  const testDbUrl = "postgresql://postgres@127.0.0.1:5432/rawijli_next_test";
  assertSafeTestDatabaseUrl(testDbUrl);
  process.env.DATABASE_URL = testDbUrl;
  process.env.PGPASSWORD = pw;
  process.env.REDIS_URL = process.env.TEST_REDIS_URL || process.env.REDIS_URL || localEnv.REDIS_URL || "redis://127.0.0.1:16379";
  const basePrefix = `rawijli-test-vitest-${process.pid}-${Date.now()}`;
  process.env.RAWIJLI_VITEST_BASE_PREFIX = basePrefix;

  const primaryUrl = "postgresql://postgres@127.0.0.1:5432/rawijli_next";
  const primarySql = postgres(primaryUrl, { password: pw, max: 1 });
  const primaryBefore = (await primarySql`select count(*)::int as c from users`)[0].c;

  // Verify migrations on isolated test DB (applies 0 migrations when already up-to-date).
  const mig = spawnSync("npx drizzle-kit migrate", {
    cwd: root,
    shell: true,
    timeout: 180_000,
    env: { ...process.env, DATABASE_URL: testDbUrl, PGPASSWORD: pw },
    encoding: "utf8",
    windowsHide: true,
  });
  if (mig.status !== 0) {
    throw new Error("drizzle-kit migrate failed on rawijli_next_test: " + String(mig.stderr || mig.stdout).slice(-800));
  }

  const sql = postgres(testDbUrl, { password: pw, max: 1 });
  const currentDb = (await sql`select current_database() as db`)[0].db;
  if (currentDb !== "rawijli_next_test") {
    throw new Error(`Refusing global seed: connected to "${currentDb}" instead of rawijli_next_test.`);
  }
  await sql.end();

  // Clean + seed test DB only (guarded by both SQL current_database() check and test-db-guard inside script).
  const sql2 = postgres(testDbUrl, { password: pw, max: 1 });
  const rows = await sql2`select tablename from pg_tables where schemaname = 'public' and tablename <> '__drizzle_migrations'`;
  const quoted = rows.map((r) => `"public"."${String(r.tablename)}"`).join(", ");
  if (quoted) await sql2.unsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
  await sql2.end();

  const seed = spawnSync(process.execPath, ["scripts/seed-fixtures.mjs"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testDbUrl, PGPASSWORD: pw },
    encoding: "utf8",
    windowsHide: true,
  });
  if (seed.status !== 0) throw new Error("seed-fixtures failed: " + (seed.stdout || "") + (seed.stderr || ""));

  return async () => {
    // 1. Verify primary database was never touched
    const primaryAfter = (await primarySql`select count(*)::int as c from users`)[0].c;
    await primarySql.end({ timeout: 5 });
    if (primaryAfter !== primaryBefore) {
      throw new Error(`[vitest safety] Primary database rawijli_next user count changed during tests (${primaryBefore} -> ${primaryAfter})!`);
    }
    console.log(`[vitest globalSetup] Primary rawijli_next users unchanged (${primaryBefore} before -> ${primaryAfter} after).`);

    // 2. Delete only Redis keys belonging to this Vitest run namespace
    const redis = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:16379", { maxRetriesPerRequest: 2 });
    redis.on("error", () => {});
    let cursor = "0";
    let removed = 0;
    do {
      const [next, keys] = (await redis.scan(cursor, "MATCH", `${basePrefix}*`, "COUNT", 300)) as [string, string[]];
      cursor = next;
      if (keys.length) removed += (await redis.unlink(...keys)) as number;
    } while (cursor !== "0");
    console.log(`[vitest globalSetup] Cleaned ${removed} test Redis keys under namespace ${basePrefix}*`);
    redis.disconnect();
  };
}
