import "server-only";

import { and, asc, desc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { freelancerProfiles, grants, subscriptions, users, workspaces } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import {
  assertRole,
  assertWorkspaceAccess,
  assertWorkspaceOwner,
  isWorkspacePermission,
  normalizePermissions,
  WORKSPACE_PERMISSIONS,
} from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeGrant, serializeSubscription, serializeUser, serializeWorkspace } from "@/server/serializers";
import { uuidParam, uuidSchema } from "@/server/http/validate";
import { getSubscription } from "@/server/db/queries";
import { recordAudit } from "@/server/audit";

const workspacePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    industry: z.string().trim().max(80).nullable().optional(),
    timezone: z.string().trim().max(80).nullable().optional(),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, "Use a 3-letter ISO currency code")
      .optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

const accountPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().max(120).nullable().optional(),
    company: z.string().trim().max(160).nullable().optional(),
    avatar: z
      .string()
      .trim()
      .max(500)
      .refine((v) => v === "" || v.startsWith("/") || /^https?:\/\//i.test(v), "Avatar must be a URL or uploaded path")
      .nullable()
      .optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), "Provide at least one field");

const grantCreateSchema = z.object({
  freelancerId: uuidSchema,
  accessEnabled: z.boolean().optional(),
  permissions: z.record(z.string(), z.boolean()).optional(),
});

const grantPatchSchema = z
  .object({
    accessEnabled: z.boolean().optional(),
    permission: z.string().optional(),
    value: z.boolean().optional(),
    permissions: z.record(z.string(), z.boolean()).optional(),
  })
  .refine(
    (data) =>
      data.accessEnabled !== undefined ||
      (data.permission !== undefined && data.value !== undefined) ||
      data.permissions !== undefined,
    "Provide accessEnabled, permission/value, or permissions",
  );

export async function getWorkspace(actor: SessionActor, workspaceIdRaw: string) {
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  const access = await assertWorkspaceAccess(actor, workspaceId);
  const db = getDb();
  const sub = await getSubscription(db, workspaceId);
  return {
    workspace: serializeWorkspace(access.workspace),
    subscription: sub ? serializeSubscription(sub) : null,
  };
}

export async function updateWorkspace(actor: SessionActor, workspaceIdRaw: string, input: unknown) {
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  const data = workspacePatchSchema.parse(input);
  await assertWorkspaceOwner(actor, workspaceId);
  const db = getDb();
  const patch: Partial<typeof workspaces.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) patch.name = data.name;
  if (data.industry !== undefined) patch.industry = data.industry || null;
  if (data.timezone !== undefined) patch.timezone = data.timezone || null;
  if (data.currency !== undefined) patch.currency = data.currency;
  const [updated] = await db.update(workspaces).set(patch).where(eq(workspaces.id, workspaceId)).returning();
  if (!updated) throw new AppError({ message: "Workspace not found", status: 404, code: "NOT_FOUND" });
  return serializeWorkspace(updated);
}

export async function updateAccount(actor: SessionActor, input: unknown) {
  const data = accountPatchSchema.parse(input);
  const db = getDb();
  const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (data.name !== undefined) patch.name = data.name;
  if (data.title !== undefined) patch.title = data.title || null;
  if (data.company !== undefined) patch.company = data.company || null;
  if (data.avatar !== undefined) patch.avatar = data.avatar || null;
  const [updated] = await db.update(users).set(patch).where(eq(users.id, actor.id)).returning();
  if (!updated) throw new AppError({ message: "Account not found", status: 404, code: "NOT_FOUND" });
  return serializeUser(updated);
}

export async function listGrants(actor: SessionActor, workspaceIdRaw: string, searchParams?: URLSearchParams) {
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  await assertWorkspaceOwner(actor, workspaceId);
  const db = getDb();
  const conditions = [eq(grants.workspaceId, workspaceId)];
  const q = (searchParams?.get("q") ?? "").trim().slice(0, 120);
  if (q) {
    const matching = await db
      .select({ id: freelancerProfiles.id })
      .from(freelancerProfiles)
      .where(or(ilike(freelancerProfiles.name, `%${q}%`), ilike(freelancerProfiles.headline, `%${q}%`)));
    if (matching.length === 0) return [];
    conditions.push(
      or(...matching.map((m) => eq(grants.freelancerId, m.id)))!,
    );
  }
  const rows = await db.select().from(grants).where(and(...conditions)).orderBy(desc(grants.createdAt));
  return rows.map(serializeGrant);
}

export async function createGrant(actor: SessionActor, workspaceIdRaw: string, input: unknown) {
  const workspaceId = uuidParam(workspaceIdRaw, "Workspace");
  await assertWorkspaceOwner(actor, workspaceId);
  const data = grantCreateSchema.parse(input);
  const db = getDb();
  const existing = await db
    .select({ id: grants.id })
    .from(grants)
    .where(and(eq(grants.workspaceId, workspaceId), eq(grants.freelancerId, data.freelancerId)))
    .limit(1);
  if (existing[0]) {
    throw new AppError({ message: "This freelancer already has a grant for the workspace", status: 409, code: "CONFLICT" });
  }
  const freelancer = await db
    .select({ id: freelancerProfiles.id })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.id, data.freelancerId))
    .limit(1);
  if (!freelancer[0]) throw new AppError({ message: "Freelancer not found", status: 404, code: "NOT_FOUND" });

  const permissions = normalizePermissions(data.permissions);
  const [created] = await db
    .insert(grants)
    .values({ workspaceId, freelancerId: data.freelancerId, accessEnabled: data.accessEnabled ?? true, permissions })
    .returning();
  await recordAudit(db, actor, {
    action: "grant.created",
    entityType: "grant",
    entityId: created.id,
    workspaceId,
    summary: "Granted workspace access to freelancer",
    metadata: { freelancerId: data.freelancerId, accessEnabled: created.accessEnabled, permissions },
  });
  return serializeGrant(created);
}

async function loadOwnedGrant(actor: SessionActor, grantIdRaw: string) {
  const grantId = uuidParam(grantIdRaw, "Grant");
  const db = getDb();
  const rows = await db.select().from(grants).where(eq(grants.id, grantId)).limit(1);
  const grant = rows[0];
  if (!grant) throw new AppError({ message: "Grant not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspaceOwner(actor, grant.workspaceId);
  return grant;
}

export async function updateGrant(actor: SessionActor, grantIdRaw: string, input: unknown) {
  const data = grantPatchSchema.parse(input);
  const grant = await loadOwnedGrant(actor, grantIdRaw);
  const db = getDb();

  let permissions = normalizePermissions(grant.permissions);
  if (data.permissions) {
    permissions = normalizePermissions({ ...permissions, ...data.permissions });
  }
  if (data.permission !== undefined) {
    if (!isWorkspacePermission(data.permission)) {
      throw new AppError({
        message: "Unknown permission",
        status: 422,
        code: "VALIDATION_ERROR",
        errors: { permission: [`Expected one of: ${WORKSPACE_PERMISSIONS.join(", ")}`] },
      });
    }
    permissions = { ...permissions, [data.permission]: data.value === true };
  }

  const [updated] = await db
    .update(grants)
    .set({
      accessEnabled: data.accessEnabled ?? grant.accessEnabled,
      permissions,
      updatedAt: new Date(),
    })
    .where(eq(grants.id, grant.id))
    .returning();
  await recordAudit(db, actor, {
    action: "grant.updated",
    entityType: "grant",
    entityId: grant.id,
    workspaceId: grant.workspaceId,
    summary: "Updated workspace access grant",
    metadata: {
      freelancerId: grant.freelancerId,
      accessEnabledFrom: grant.accessEnabled,
      accessEnabledTo: updated.accessEnabled,
      permissions,
    },
  });
  return serializeGrant(updated);
}

export async function deleteGrant(actor: SessionActor, grantIdRaw: string) {
  const grant = await loadOwnedGrant(actor, grantIdRaw);
  const db = getDb();
  await db.delete(grants).where(eq(grants.id, grant.id));
  await recordAudit(db, actor, {
    action: "grant.deleted",
    entityType: "grant",
    entityId: grant.id,
    workspaceId: grant.workspaceId,
    summary: "Removed workspace access grant",
    metadata: { freelancerId: grant.freelancerId },
  });
  return { ok: true };
}

/** Lists workspaces where the freelancer currently has an enabled grant (never exposes grants without access). */
export async function listClientWorkspaces(actor: SessionActor) {
  assertRole(actor, ["freelancer"]);
  if (!actor.freelancerProfileId) return [];
  const db = getDb();
  const rows = await db
    .select({ workspace: workspaces })
    .from(grants)
    .innerJoin(workspaces, eq(workspaces.id, grants.workspaceId))
    .where(and(eq(grants.freelancerId, actor.freelancerProfileId), eq(grants.accessEnabled, true)))
    .orderBy(asc(workspaces.name));
  return rows.map((r) => serializeWorkspace(r.workspace));
}

/** Lists workspace subscriptions owned by the actor (used in workspace settings). */
export async function listOwnedSubscriptions(actor: SessionActor) {
  assertRole(actor, ["owner"]);
  const db = getDb();
  const rows = await db
    .select({ subscription: subscriptions })
    .from(subscriptions)
    .innerJoin(workspaces, eq(workspaces.id, subscriptions.workspaceId))
    .where(eq(workspaces.ownerId, actor.id))
    .orderBy(desc(subscriptions.createdAt));
  return rows.map((r) => serializeSubscription(r.subscription));
}
