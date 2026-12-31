import "server-only";

import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { requireAuth } from "./require-auth";
import { assertRole } from "@/server/authz/permissions";
import type { SessionActor } from "./session";

export type MaintenanceActor = SessionActor | { id: null; role: "system" };

/**
 * Allows scheduled maintenance jobs to be triggered either by:
 * - an authenticated admin session with CSRF header, or
 * - a cron worker presenting `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is configured.
 */
export async function requireCronOrAdmin(request: NextRequest): Promise<MaintenanceActor> {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    const header = request.headers.get("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (match) {
      const presented = Buffer.from(match[1].trim(), "utf8");
      const expected = Buffer.from(cronSecret, "utf8");
      if (presented.length === expected.length && timingSafeEqual(presented, expected)) {
        return { id: null, role: "system" };
      }
    }
  }
  const actor = await requireAuth(request);
  assertRole(actor, ["admin"]);
  return actor;
}
