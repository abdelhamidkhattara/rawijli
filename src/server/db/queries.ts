import "server-only";

import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "./drizzle";
import {
  users,
  workspaces,
  subscriptions,
  freelancerProfiles,
  freelancerPackages,
  freelancerPortfolioItems,
  threads,
  directMessages,
  metricPoints,
  grants,
  contracts,
  milestones,
  deliverables,
  deliverableVersions,
  deliverableComments,
} from "./schema";
import {
  serializeFreelancer,
  serializeUser,
  serializeWorkspace,
  serializeThread,
  serializeDirectMessage,
  serializeMetricPoint,
  serializeContract,
  serializeDeliverable,
} from "@/server/serializers";
import type { FreelancerProfile, UserSummary, User, Workspace } from "@/shared/types/domain";
import { addDaysIso, todayIso } from "@/server/http/validate";

export function toUserSummary(user: User): UserSummary {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    avatar: user.avatar,
    title: user.title,
    company: user.company,
    workspaceId: user.workspaceId,
    freelancerId: user.freelancerId,
    status: user.status,
  };
}

export async function loadUserSummaries(db: Db, ids?: string[]): Promise<UserSummary[]> {
  if (ids && ids.length === 0) return [];
  const rows = ids
    ? await db
        .select({
          id: users.id,
          name: users.name,
          role: users.role,
          avatar: users.avatar,
          title: users.title,
          company: users.company,
          workspaceId: users.workspaceId,
          freelancerProfileId: users.freelancerProfileId,
          status: users.status,
        })
        .from(users)
        .where(inArray(users.id, ids))
    : await db
        .select({
          id: users.id,
          name: users.name,
          role: users.role,
          avatar: users.avatar,
          title: users.title,
          company: users.company,
          workspaceId: users.workspaceId,
          freelancerProfileId: users.freelancerProfileId,
          status: users.status,
        })
        .from(users);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    avatar: row.avatar,
    title: row.title,
    company: row.company,
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerProfileId,
    status: row.status,
  }));
}

export async function loadFreelancerBundles(db: Db, ids?: string[]): Promise<FreelancerProfile[]> {
  if (ids && ids.length === 0) return [];
  const profiles = ids
    ? await db.select().from(freelancerProfiles).where(inArray(freelancerProfiles.id, ids))
    : await db.select().from(freelancerProfiles);
  if (profiles.length === 0) return [];
  const profileIds = profiles.map((p) => p.id);
  const [pkgs, items, userRows] = await Promise.all([
    db.select().from(freelancerPackages).where(inArray(freelancerPackages.freelancerProfileId, profileIds)),
    db.select().from(freelancerPortfolioItems).where(inArray(freelancerPortfolioItems.freelancerProfileId, profileIds)),
    db
      .select({ id: users.id, avatar: users.avatar })
      .from(users)
      .where(
        inArray(
          users.id,
          profiles.map((p) => p.userId),
        ),
      ),
  ]);
  const avatarByUser = new Map(userRows.map((u) => [u.id, u.avatar]));
  return profiles.map((profile) =>
    serializeFreelancer(
      profile,
      pkgs.filter((pkg) => pkg.freelancerProfileId === profile.id),
      items.filter((item) => item.freelancerProfileId === profile.id),
      avatarByUser.get(profile.userId),
    ),
  );
}

export async function loadFreelancerById(db: Db, id: string): Promise<FreelancerProfile | null> {
  const list = await loadFreelancerBundles(db, [id]);
  return list[0] ?? null;
}

export async function loadThreadsForParticipant(db: Db, userId: string) {
  const rows = await db
    .select()
    .from(threads)
    .where(sql`${threads.participants} @> ${JSON.stringify([userId])}::jsonb`)
    .orderBy(desc(threads.updatedAt));
  return rows.map(serializeThread);
}

export async function loadMessagesForThreads(db: Db, threadIds: string[]) {
  if (threadIds.length === 0) return [];
  const rows = await db
    .select()
    .from(directMessages)
    .where(inArray(directMessages.threadId, threadIds))
    .orderBy(asc(directMessages.createdAt));
  return rows.map(serializeDirectMessage);
}

export async function loadSeries(db: Db, workspaceIds: string[]) {
  if (workspaceIds.length === 0) return {} as Record<string, ReturnType<typeof serializeMetricPoint>[]>;
  const from = addDaysIso(todayIso(), -13);
  const rows = await db
    .select()
    .from(metricPoints)
    .where(and(inArray(metricPoints.workspaceId, workspaceIds), gte(metricPoints.date, from)))
    .orderBy(asc(metricPoints.date));
  const result: Record<string, ReturnType<typeof serializeMetricPoint>[]> = {};
  for (const row of rows) {
    (result[row.workspaceId] ??= []).push(serializeMetricPoint(row));
  }
  return result;
}

export async function loadContractsForWorkspaces(db: Db, workspaceIds: string[]) {
  if (workspaceIds.length === 0) return [];
  const rows = await db.select().from(contracts).where(inArray(contracts.workspaceId, workspaceIds)).orderBy(desc(contracts.startedAt));
  if (rows.length === 0) return [];
  const ms = await db
    .select()
    .from(milestones)
    .where(
      inArray(
        milestones.contractId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(milestones.createdAt));
  return rows.map((row) =>
    serializeContract(
      row,
      ms.filter((m) => m.contractId === row.id),
    ),
  );
}

export async function loadContractsForFreelancer(db: Db, freelancerId: string) {
  const rows = await db.select().from(contracts).where(eq(contracts.freelancerId, freelancerId)).orderBy(desc(contracts.startedAt));
  if (rows.length === 0) return [];
  const ms = await db
    .select()
    .from(milestones)
    .where(
      inArray(
        milestones.contractId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(milestones.createdAt));
  return rows.map((row) =>
    serializeContract(
      row,
      ms.filter((m) => m.contractId === row.id),
    ),
  );
}

export async function loadDeliverablesForWorkspaces(db: Db, workspaceIds: string[]) {
  if (workspaceIds.length === 0) return [];
  const rows = await db
    .select()
    .from(deliverables)
    .where(inArray(deliverables.workspaceId, workspaceIds))
    .orderBy(desc(deliverables.submittedAt));
  return hydrateDeliverables(db, rows);
}

export async function hydrateDeliverables(db: Db, rows: (typeof deliverables.$inferSelect)[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [versions, comments] = await Promise.all([
    db.select().from(deliverableVersions).where(inArray(deliverableVersions.deliverableId, ids)).orderBy(asc(deliverableVersions.version)),
    db.select().from(deliverableComments).where(inArray(deliverableComments.deliverableId, ids)).orderBy(asc(deliverableComments.createdAt)),
  ]);
  return rows.map((row) =>
    serializeDeliverable(
      row,
      versions.filter((v) => v.deliverableId === row.id),
      comments.filter((c) => c.deliverableId === row.id),
    ),
  );
}

export async function getOwnedWorkspaces(db: Db, ownerId: string): Promise<Workspace[]> {
  const rows = await db.select().from(workspaces).where(eq(workspaces.ownerId, ownerId)).orderBy(asc(workspaces.createdAt));
  return rows.map(serializeWorkspace);
}

export async function getSubscription(db: Db, workspaceId: string) {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.workspaceId, workspaceId)).limit(1);
  return rows[0] ?? null;
}

export async function getEnabledGrantWorkspaceIds(db: Db, freelancerId: string) {
  const rows = await db
    .select({ workspaceId: grants.workspaceId })
    .from(grants)
    .where(and(eq(grants.freelancerId, freelancerId), eq(grants.accessEnabled, true)));
  return rows.map((r) => r.workspaceId);
}

export { serializeUser };
