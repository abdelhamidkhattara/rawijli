import "server-only";

import { auditLogs } from "@/server/db/schema";
import type { Db } from "@/server/db/drizzle";
import type { SessionActor } from "@/server/auth/session";

type AuditDb = Pick<Db, "insert">;

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  workspaceId?: string | null;
  summary?: string | null;
  metadata?: Record<string, unknown>;
}

/** Writes an immutable audit record inside the caller's db/transaction handle. */
export async function recordAudit(db: AuditDb, actor: Pick<SessionActor, "id" | "role"> | { id: null; role: "system" }, entry: AuditInput) {
  await db.insert(auditLogs).values({
    actorId: actor.id,
    actorRole: actor.role,
    action: entry.action.slice(0, 120),
    entityType: entry.entityType.slice(0, 80),
    entityId: entry.entityId ?? null,
    workspaceId: entry.workspaceId ?? null,
    summary: entry.summary ? entry.summary.slice(0, 500) : null,
    metadata: entry.metadata ?? {},
  });
}
