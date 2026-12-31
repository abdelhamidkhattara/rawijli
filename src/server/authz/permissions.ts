import "server-only";

import { and, eq } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import { grants, workspaces } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import type { SessionActor } from "@/server/auth/session";

export const WORKSPACE_PERMISSIONS = [
  "view_analytics",
  "upload_creatives",
  "draft_campaigns",
  "adjust_budgets",
  "schedule_posts",
] as const;

export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];

export function isWorkspacePermission(value: unknown): value is WorkspacePermission {
  return typeof value === "string" && (WORKSPACE_PERMISSIONS as readonly string[]).includes(value);
}

/** Ensures every known permission key exists as a boolean (least privilege default: false). */
export function normalizePermissions(input: unknown): Record<WorkspacePermission, boolean> {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const result = {} as Record<WorkspacePermission, boolean>;
  for (const key of WORKSPACE_PERMISSIONS) {
    result[key] = source[key] === true;
  }
  return result;
}

export function forbidden(message = "Forbidden") {
  return new AppError({ message, status: 403, code: "FORBIDDEN" });
}

export async function assertWorkspaceAccess(actor: SessionActor, workspaceId: string) {
  const db = getDb();
  const rows = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const workspace = rows[0];
  if (!workspace) {
    throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });
  }

  if (actor.role === "owner") {
    if (workspace.ownerId !== actor.id) throw forbidden();
    return { workspace, grant: null as null };
  }

  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) throw forbidden();
    const grantRows = await db
      .select()
      .from(grants)
      .where(and(eq(grants.workspaceId, workspaceId), eq(grants.freelancerId, actor.freelancerProfileId)))
      .limit(1);
    const grant = grantRows[0];
    if (!grant || !grant.accessEnabled) throw forbidden();
    return { workspace, grant };
  }

  // Admins are not workspace members by default.
  throw forbidden();
}

/** Strict owner-only access to a workspace (used for management/mutations). */
export async function assertWorkspaceOwner(actor: SessionActor, workspaceId: string) {
  if (actor.role !== "owner") throw forbidden();
  const db = getDb();
  const rows = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const workspace = rows[0];
  if (!workspace) {
    throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });
  }
  if (workspace.ownerId !== actor.id) throw forbidden();
  return workspace;
}

export async function assertWorkspacePermission(
  actor: SessionActor,
  workspaceId: string,
  permission: WorkspacePermission,
) {
  const access = await assertWorkspaceAccess(actor, workspaceId);
  if (actor.role === "owner") return access;
  const permissions = normalizePermissions(access.grant?.permissions);
  if (!permissions[permission]) throw forbidden();
  return access;
}

export function assertRole(actor: SessionActor, roles: SessionActor["role"][]) {
  if (!roles.includes(actor.role)) throw forbidden();
}

/** Resolves an explicit workspaceId or falls back to the owner's primary workspace. */
export async function resolveWorkspaceId(actor: SessionActor, raw: string | null | undefined): Promise<string> {
  const value = (raw ?? "").trim();
  if (value) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      throw new AppError({
        message: "Validation failed",
        status: 422,
        code: "VALIDATION_ERROR",
        errors: { workspaceId: ["Invalid workspace id"] },
      });
    }
    return value;
  }
  if (actor.role === "owner") {
    const db = getDb();
    const rows = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.ownerId, actor.id))
      .limit(1);
    if (rows[0]) return rows[0].id;
  }
  throw new AppError({
    message: "Validation failed",
    status: 422,
    code: "VALIDATION_ERROR",
    errors: { workspaceId: ["workspaceId is required"] },
  });
}
