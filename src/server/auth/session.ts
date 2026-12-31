import "server-only";
import { AppError } from "@/server/http/errors";

import { cookies, headers } from "next/headers";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import { sessions, users } from "@/server/db/schema";
import { getServerEnv } from "@/env";
import { generateOpaqueToken } from "./password";

export const SESSION_COOKIE = "rawijli_session";
export const LEGACY_SESSION_COOKIE = "rawijli_token";
export const CSRF_HEADER = "x-csrf-token";
const SESSION_TTL_DAYS = 30;

export type SessionActor = {
  id: string;
  role: "owner" | "freelancer" | "admin";
  email: string;
  name: string;
  status: "active" | "pending" | "suspended";
  workspaceId: string | null;
  freelancerProfileId: string | null;
};

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function getSecret() {
  const env = getServerEnv();
  return env.SESSION_SECRET ?? "dev-insecure-session-secret-change-me-32chars";
}

export function makeCsrfToken(sessionToken: string) {
  return createHmac("sha256", getSecret()).update(sessionToken).digest("base64url");
}

export function verifyCsrfToken(sessionToken: string, presented: string | null | undefined) {
  if (!presented) return false;
  const expected = Buffer.from(makeCsrfToken(sessionToken));
  const actual = Buffer.from(presented);
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export async function createSession(userId: string) {
  const token = generateOpaqueToken(32);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const h = await headers();
  const ipAddress = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const userAgent = h.get("user-agent");

  const db = getDb();
  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt,
    ipAddress,
    userAgent,
  });

  const cookieStore = await cookies();
  const cookieOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  };
  cookieStore.set(SESSION_COOKIE, token, cookieOptions);
  cookieStore.set(LEGACY_SESSION_COOKIE, token, cookieOptions);

  return { token, expiresAt };
}

export async function revokeCurrentSession() {
  const cookieStore = await cookies();
  const tokens = Array.from(
    new Set(
      [cookieStore.get(SESSION_COOKIE)?.value, cookieStore.get(LEGACY_SESSION_COOKIE)?.value].filter(
        (v): v is string => typeof v === "string" && v.length > 0,
      ),
    ),
  );
  if (tokens.length) {
    const db = getDb();
    await db.delete(sessions).where(inArray(sessions.tokenHash, tokens.map(sha256)));
  }
  cookieStore.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: new Date(0) });
  cookieStore.set(LEGACY_SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: new Date(0) });
}

export async function getSessionToken(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE)?.value ?? cookieStore.get(LEGACY_SESSION_COOKIE)?.value ?? null;
}

export async function getSessionActor(): Promise<SessionActor | null> {
  const token = await getSessionToken();
  if (!token) return null;
  const db = getDb();
  const now = new Date();
  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      role: users.role,
      email: users.email,
      name: users.name,
      status: users.status,
      workspaceId: users.workspaceId,
      freelancerProfileId: users.freelancerProfileId,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, now)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  // Throttle lastSeenAt writes to avoid a DB write on every request.
  if (!row.lastSeenAt || now.getTime() - row.lastSeenAt.getTime() > 5 * 60 * 1000) {
    await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.sessionId));
  }

  return {
    id: row.userId,
    role: row.role,
    email: row.email,
    name: row.name,
    status: row.status,
    workspaceId: row.workspaceId,
    freelancerProfileId: row.freelancerProfileId,
  };
}

export async function requireSessionActor(): Promise<SessionActor> {
  const actor = await getSessionActor();
  if (!actor) throw new AppError({ message: "Unauthenticated", status: 401, code: "UNAUTHORIZED" });
  if (actor.status === "suspended") throw new AppError({ message: "Account suspended", status: 403, code: "FORBIDDEN" });
  return actor;
}


