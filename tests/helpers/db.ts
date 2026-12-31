import { spawnSync } from "node:child_process";
import postgres from "postgres";
import { assertSafeTestDatabaseUrl } from "../../scripts/test-db-guard.mjs";
import type { SessionActor } from "@/server/auth/session";

export const ROOT = process.cwd();

export const U = {
  owner: "10000000-0000-4000-8000-000000000001",
  marcus: "10000000-0000-4000-8000-000000000002",
  jonas: "10000000-0000-4000-8000-000000000003",
  leila: "10000000-0000-4000-8000-000000000004",
  owen: "10000000-0000-4000-8000-000000000005",
  admin: "10000000-0000-4000-8000-000000000006",
};
export const P = {
  leila: "30000000-0000-4000-8000-000000000001",
  jonas: "30000000-0000-4000-8000-000000000003",
  owen: "30000000-0000-4000-8000-000000000005",
};
export const W = { lumina: "20000000-0000-4000-8000-000000000001", north: "20000000-0000-4000-8000-000000000002" };
export const C = {
  c1: "40000000-0000-4000-8000-000000000001",
  c2: "40000000-0000-4000-8000-000000000002",
  c3: "40000000-0000-4000-8000-000000000003",
  north: "40000000-0000-4000-8000-000000000004",
};
export const K1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
export const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
export const M = {
  m1: "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
  m2: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
  m3: "cccccccc-cccc-4ccc-8ccc-cccccccccc03",
  m4: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
};

let sqlInstance: ReturnType<typeof postgres> | null = null;

export function getTestSql() {
  const url = process.env.DATABASE_URL!;
  assertSafeTestDatabaseUrl(url);
  if (!sqlInstance) {
    sqlInstance = postgres(url, { password: process.env.PGPASSWORD, max: 4, onnotice: () => {} });
  }
  return sqlInstance;
}

export async function closeTestSql() {
  if (sqlInstance) {
    const s = sqlInstance;
    sqlInstance = null;
    await s.end({ timeout: 5 });
  }
}

/** TRUNCATEs ONLY rawijli_next_test after verifying current_database(), then runs guarded seed-fixtures.mjs. */
export async function reseedTestDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL!;
  const guard = assertSafeTestDatabaseUrl(url);
  const sql = getTestSql();
  const actualDb = (await sql`select current_database() as db`)[0].db;
  if (actualDb !== guard.dbName || actualDb !== "rawijli_next_test") {
    throw new Error(`[test safety] Refusing TRUNCATE on unexpected database "${actualDb}".`);
  }
  const rows = await sql`select tablename from pg_tables where schemaname = 'public' and tablename <> '__drizzle_migrations'`;
  const quoted = rows.map((r) => `"public"."${String(r.tablename)}"`).join(", ");
  if (quoted) await sql.unsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
  const r = spawnSync(process.execPath, ["scripts/seed-fixtures.mjs"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, PGPASSWORD: process.env.PGPASSWORD },
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error("seed-fixtures failed: " + (r.stdout || "") + (r.stderr || ""));
}

/** Builds a real SessionActor from the user's live database row. */
export async function actorForUser(userId: string): Promise<SessionActor> {
  const sql = getTestSql();
  const rows = await sql`select id, role, email, name, status, workspace_id, freelancer_profile_id from users where id = ${userId}`;
  const u = rows[0] as {
    id: string;
    role: "owner" | "freelancer" | "admin";
    email: string;
    name: string;
    status: SessionActor["status"];
    workspace_id: string | null;
    freelancer_profile_id: string | null;
  };
  if (!u) throw new Error(`User ${userId} not found in test database`);
  return {
    id: u.id,
    role: u.role,
    email: u.email,
    name: u.name,
    status: u.status,
    workspaceId: u.workspace_id,
    freelancerProfileId: u.freelancer_profile_id,
  };
}
