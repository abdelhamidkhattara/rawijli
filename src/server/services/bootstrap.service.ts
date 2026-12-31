import "server-only";

import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import type { Db } from "@/server/db/drizzle";
import {
  workspaces,
  subscriptions,
  connections,
  campaigns,
  adSets,
  ads,
  grants,
  approvals,
  calendarItems,
  creatives,
  chatMessages,
  deliverables,
  jobBriefs,
  proposals,
  invitations,
  disputes,
  notifications,
  reports,
  freelancerProfiles,
  users,
  threads,
  transactions,
  auditLogs,
} from "@/server/db/schema";
import type { SessionActor } from "@/server/auth/session";
import type { AppState } from "@/shared/types/domain";
import {
  serializeAd,
  serializeAdSet,
  serializeApproval,
  serializeCalendarItem,
  serializeCampaign,
  serializeChatMessage,
  serializeConnection,
  serializeCreative,
  serializeDispute,
  serializeGrant,
  serializeInvitation,
  serializeJob,
  serializeNotification,
  serializeProposal,
  serializeReport,
  serializeSubscription,
  serializeTransaction,
  serializeAuditLog,
  serializeUser,
  serializeWorkspace,
} from "@/server/serializers";
import {
  getEnabledGrantWorkspaceIds,
  getOwnedWorkspaces,
  hydrateDeliverables,
  loadContractsForFreelancer,
  loadContractsForWorkspaces,
  loadFreelancerBundles,
  loadMessagesForThreads,
  loadSeries,
  loadThreadsForParticipant,
  loadUserSummaries,
} from "@/server/db/queries";

export function emptyAppState(): AppState {
  return {
    version: 2,
    users: [],
    workspaces: [],
    subscriptions: [],
    connections: [],
    campaigns: [],
    adSets: [],
    ads: [],
    series: {},
    freelancers: [],
    jobs: [],
    proposals: [],
    invitations: [],
    contracts: [],
    grants: [],
    approvals: [],
    calendar: [],
    creatives: [],
    chats: [],
    threads: [],
    messages: [],
    deliverables: [],
    disputes: [],
    notifications: [],
    reports: [],
    transactions: [],
    auditLogs: [],
  };
}

async function attachTransactionsAndAudit(db: Db, actor: SessionActor, state: AppState): Promise<AppState> {
  if (actor.role === "admin") {
    const [txRows, auditRows] = await Promise.all([
      db.select().from(transactions).orderBy(desc(transactions.createdAt)).limit(200),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(200),
    ]);
    state.transactions = txRows.map(serializeTransaction);
    state.auditLogs = auditRows.map(serializeAuditLog);
    return state;
  }

  const scopeIds =
    actor.role === "owner"
      ? state.workspaces.map((w) => w.id)
      : Array.from(new Set(state.grants.filter((g) => g.accessEnabled !== false).map((g) => g.workspaceId)));
  if (scopeIds.length) {
    const [txRows, auditRows] = await Promise.all([
      db.select().from(transactions).where(inArray(transactions.workspaceId, scopeIds)).orderBy(desc(transactions.createdAt)).limit(200),
      db.select().from(auditLogs).where(inArray(auditLogs.workspaceId, scopeIds)).orderBy(desc(auditLogs.createdAt)).limit(100),
    ]);
    state.transactions = txRows.map(serializeTransaction);
    state.auditLogs = auditRows.map(serializeAuditLog);
  }
  return state;
}

function ids<T>(rows: T[], pick: (row: T) => string | null | undefined): string[] {
  return Array.from(new Set(rows.map(pick).filter((v): v is string => typeof v === "string" && v.length > 0)));
}

async function threadBundle(db: Db, userId: string) {
  const threadList = await loadThreadsForParticipant(db, userId);
  const messages = await loadMessagesForThreads(
    db,
    threadList.map((t) => t.id),
  );
  const participantIds = ids(threadList.flatMap((t) => t.participants), (v) => v);
  return { threadList, messages, participantIds };
}

async function notificationsFor(db: Db, userId: string) {
  const rows = await db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(100);
  return rows.map(serializeNotification);
}

async function bootstrapOwner(db: Db, actor: SessionActor): Promise<AppState> {
  const state = emptyAppState();
  const owned = await getOwnedWorkspaces(db, actor.id);
  const workspaceIds = owned.map((w) => w.id);
  const self = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
  const participant = await threadBundle(db, actor.id);
  state.workspaces = owned;
  state.threads = participant.threadList;
  state.messages = participant.messages;
  state.notifications = await notificationsFor(db, actor.id);
  if (workspaceIds.length === 0) {
    state.users = await loadUserSummaries(db, [actor.id]);
    state.freelancers = (await loadFreelancerBundles(db)).filter((f) => f.vetting === "approved");
    return state;
  }

  const [
    subRows,
    connRows,
    campaignRows,
    grantRows,
    approvalRows,
    calendarRows,
    creativeRows,
    chatRows,
    jobRows,
    inviteRows,
    reportRows,
    series,
    contractList,
    deliverableRows,
  ] = await Promise.all([
    db.select().from(subscriptions).where(inArray(subscriptions.workspaceId, workspaceIds)),
    db.select().from(connections).where(inArray(connections.workspaceId, workspaceIds)).orderBy(desc(connections.createdAt)),
    db.select().from(campaigns).where(inArray(campaigns.workspaceId, workspaceIds)).orderBy(desc(campaigns.createdAt)),
    db.select().from(grants).where(inArray(grants.workspaceId, workspaceIds)).orderBy(desc(grants.createdAt)),
    db.select().from(approvals).where(inArray(approvals.workspaceId, workspaceIds)).orderBy(desc(approvals.createdAt)),
    db.select().from(calendarItems).where(inArray(calendarItems.workspaceId, workspaceIds)).orderBy(calendarItems.date),
    db.select().from(creatives).where(inArray(creatives.workspaceId, workspaceIds)).orderBy(desc(creatives.createdAt)),
    db
      .select()
      .from(chatMessages)
      .where(and(inArray(chatMessages.workspaceId, workspaceIds), eq(chatMessages.userId, actor.id)))
      .orderBy(asc(chatMessages.createdAt)),
    db.select().from(jobBriefs).where(inArray(jobBriefs.workspaceId, workspaceIds)).orderBy(desc(jobBriefs.createdAt)),
    db.select().from(invitations).where(inArray(invitations.workspaceId, workspaceIds)).orderBy(desc(invitations.createdAt)),
    db.select().from(reports).where(inArray(reports.workspaceId, workspaceIds)).orderBy(desc(reports.createdAt)),
    loadSeries(db, workspaceIds),
    loadContractsForWorkspaces(db, workspaceIds),
    db.select().from(deliverables).where(inArray(deliverables.workspaceId, workspaceIds)).orderBy(desc(deliverables.submittedAt)),
  ]);

  const campaignIds = campaignRows.map((c) => c.id);
  const jobIds = jobRows.map((j) => j.id);
  const contractIds = contractList.map((c) => c.id);
  const [adSetRows, proposalRows, disputeRows] = await Promise.all([
    campaignIds.length
      ? db.select().from(adSets).where(inArray(adSets.campaignId, campaignIds)).orderBy(adSets.createdAt)
      : Promise.resolve([] as (typeof adSets.$inferSelect)[]),
    jobIds.length
      ? db.select().from(proposals).where(inArray(proposals.jobId, jobIds)).orderBy(desc(proposals.createdAt))
      : Promise.resolve([] as (typeof proposals.$inferSelect)[]),
    contractIds.length
      ? db.select().from(disputes).where(inArray(disputes.contractId, contractIds)).orderBy(desc(disputes.createdAt))
      : Promise.resolve([] as (typeof disputes.$inferSelect)[]),
  ]);
  const adSetIds = adSetRows.map((s) => s.id);
  const adRows = adSetIds.length
    ? await db.select().from(ads).where(inArray(ads.adSetId, adSetIds)).orderBy(ads.createdAt)
    : [];

  state.subscriptions = subRows.map(serializeSubscription);
  state.connections = connRows.map(serializeConnection);
  state.campaigns = campaignRows.map(serializeCampaign);
  state.adSets = adSetRows.map(serializeAdSet);
  state.ads = adRows.map(serializeAd);
  state.series = series;
  state.grants = grantRows.map(serializeGrant);
  state.approvals = approvalRows.map(serializeApproval);
  state.calendar = calendarRows.map(serializeCalendarItem);
  state.creatives = creativeRows.map(serializeCreative);
  state.chats = chatRows.map(serializeChatMessage);
  state.jobs = jobRows.map((row) => serializeJob(row));
  state.proposals = proposalRows.map(serializeProposal);
  state.invitations = inviteRows.map(serializeInvitation);
  state.contracts = contractList;
  state.disputes = disputeRows.map(serializeDispute);
  state.deliverables = await hydrateDeliverables(db, deliverableRows);
  state.reports = reportRows.map(serializeReport);

  const approvedIds = await db
    .select({ id: freelancerProfiles.id })
    .from(freelancerProfiles)
    .where(eq(freelancerProfiles.vetting, "approved"));
  const referenced = new Set<string>();
  for (const g of grantRows) referenced.add(g.freelancerId);
  for (const a of approvalRows) if (a.freelancerId) referenced.add(a.freelancerId);
  for (const c of contractList) referenced.add(c.freelancerId);
  for (const d of deliverableRows) referenced.add(d.freelancerId);
  for (const p of proposalRows) referenced.add(p.freelancerId);
  for (const i of inviteRows) referenced.add(i.freelancerId);
  for (const item of state.deliverables) referenced.add(item.freelancerId);
  for (const a of approvedIds) referenced.add(a.id);
  const freelancers = await loadFreelancerBundles(db, Array.from(referenced));
  state.freelancers = freelancers;

  const userIds = new Set<string>([actor.id, ...participant.participantIds]);
  for (const f of freelancers) userIds.add(f.userId);
  for (const row of self) userIds.add(row.id);
  state.users = await loadUserSummaries(db, Array.from(userIds));
  return state;
}

async function bootstrapFreelancer(db: Db, actor: SessionActor): Promise<AppState> {
  const state = emptyAppState();
  const participant = await threadBundle(db, actor.id);
  state.threads = participant.threadList;
  state.messages = participant.messages;
  state.notifications = await notificationsFor(db, actor.id);

  const profileId = actor.freelancerProfileId;
  if (!profileId) {
    state.users = await loadUserSummaries(db, [actor.id, ...participant.participantIds]);
    state.freelancers = (await loadFreelancerBundles(db)).filter((f) => f.vetting === "approved");
    return state;
  }

  const grantedWorkspaceIds = await getEnabledGrantWorkspaceIds(db, profileId);
  const contractList = await loadContractsForFreelancer(db, profileId);
  const inviteRows = await db.select().from(invitations).where(eq(invitations.freelancerId, profileId)).orderBy(desc(invitations.createdAt));
  const ownPropRows = await db.select({ jobId: proposals.jobId }).from(proposals).where(eq(proposals.freelancerId, profileId));
  const ownProposedJobIds = Array.from(new Set(ownPropRows.map((r) => r.jobId)));

  // Workspaces where the freelancer has an enabled grant expose their client data; workspaces tied only
  // to own contracts/invitations contribute workspace labels (name/owner) for contract & inbox rendering only.
  const labelWorkspaceIds = Array.from(
    new Set([
      ...grantedWorkspaceIds,
      ...contractList.map((c) => c.workspaceId),
      ...inviteRows.map((i) => i.workspaceId),
    ]),
  );
  const wsRows = labelWorkspaceIds.length
    ? await db.select().from(workspaces).where(inArray(workspaces.id, labelWorkspaceIds))
    : [];

  const jobBriefConditions = [
    inArray(jobBriefs.status, ["open", "reviewing"]),
    ...(grantedWorkspaceIds.length ? [inArray(jobBriefs.workspaceId, grantedWorkspaceIds)] : []),
    ...(ownProposedJobIds.length ? [inArray(jobBriefs.id, ownProposedJobIds)] : []),
  ];

  const [
    subRows,
    connRows,
    campaignRows,
    grantRows,
    approvalRows,
    calendarRows,
    creativeRows,
    jobRows,
    proposalRows,
    deliverableRows,
    chatRows,
    series,
  ] = await Promise.all([
    grantedWorkspaceIds.length ? db.select().from(subscriptions).where(inArray(subscriptions.workspaceId, grantedWorkspaceIds)) : Promise.resolve([] as (typeof subscriptions.$inferSelect)[]),
    grantedWorkspaceIds.length ? db.select().from(connections).where(inArray(connections.workspaceId, grantedWorkspaceIds)) : Promise.resolve([] as (typeof connections.$inferSelect)[]),
    grantedWorkspaceIds.length ? db.select().from(campaigns).where(inArray(campaigns.workspaceId, grantedWorkspaceIds)).orderBy(desc(campaigns.createdAt)) : Promise.resolve([] as (typeof campaigns.$inferSelect)[]),
    db.select().from(grants).where(eq(grants.freelancerId, profileId)),
    db
      .select()
      .from(approvals)
      .where(and(inArray(approvals.workspaceId, grantedWorkspaceIds.length ? grantedWorkspaceIds : ["00000000-0000-0000-0000-000000000000"]), eq(approvals.freelancerId, profileId)))
      .orderBy(desc(approvals.createdAt)),
    grantedWorkspaceIds.length ? db.select().from(calendarItems).where(inArray(calendarItems.workspaceId, grantedWorkspaceIds)).orderBy(calendarItems.date) : Promise.resolve([] as (typeof calendarItems.$inferSelect)[]),
    grantedWorkspaceIds.length ? db.select().from(creatives).where(inArray(creatives.workspaceId, grantedWorkspaceIds)).orderBy(desc(creatives.createdAt)) : Promise.resolve([] as (typeof creatives.$inferSelect)[]),
    db
      .select()
      .from(jobBriefs)
      .where(or(...jobBriefConditions))
      .orderBy(desc(jobBriefs.createdAt)),
    db.select().from(proposals).where(eq(proposals.freelancerId, profileId)).orderBy(desc(proposals.createdAt)),
    // Only the freelancer's own deliverables — never other freelancers' deliverables in shared workspaces.
    db.select().from(deliverables).where(eq(deliverables.freelancerId, profileId)).orderBy(desc(deliverables.submittedAt)),
    grantedWorkspaceIds.length
      ? db
          .select()
          .from(chatMessages)
          .where(and(inArray(chatMessages.workspaceId, grantedWorkspaceIds), eq(chatMessages.userId, actor.id)))
          .orderBy(asc(chatMessages.createdAt))
      : Promise.resolve([] as (typeof chatMessages.$inferSelect)[]),
    loadSeries(db, grantedWorkspaceIds),
  ]);

  const campaignIds = campaignRows.map((c) => c.id);
  const adSetRows = campaignIds.length ? await db.select().from(adSets).where(inArray(adSets.campaignId, campaignIds)) : [];
  const adRows = adSetRows.length ? await db.select().from(ads).where(inArray(ads.adSetId, adSetRows.map((s) => s.id))) : [];
  const contractIds = contractList.map((c) => c.id);
  const disputeRows = contractIds.length ? await db.select().from(disputes).where(inArray(disputes.contractId, contractIds)) : [];

  state.workspaces = wsRows.map(serializeWorkspace);
  state.subscriptions = subRows.map(serializeSubscription);
  state.connections = connRows.map(serializeConnection);
  state.campaigns = campaignRows.map(serializeCampaign);
  state.adSets = adSetRows.map(serializeAdSet);
  state.ads = adRows.map(serializeAd);
  state.series = series;
  state.grants = grantRows.map(serializeGrant);
  state.approvals = approvalRows.map(serializeApproval);
  state.calendar = calendarRows.map(serializeCalendarItem);
  state.creatives = creativeRows.map(serializeCreative);
  state.jobs = jobRows.map((row) => serializeJob(row));
  state.proposals = proposalRows.map(serializeProposal);
  state.invitations = inviteRows.map(serializeInvitation);
  state.contracts = contractList;
  state.deliverables = await hydrateDeliverables(db, deliverableRows);
  state.chats = chatRows.map(serializeChatMessage);
  state.disputes = disputeRows.map(serializeDispute);

  const approved = await db
    .select({ id: freelancerProfiles.id })
    .from(freelancerProfiles)
    .where(or(eq(freelancerProfiles.vetting, "approved"), eq(freelancerProfiles.id, profileId)));
  const referenced = new Set<string>([profileId, ...approved.map((a) => a.id)]);
  for (const g of grantRows) referenced.add(g.freelancerId);
  for (const a of approvalRows) if (a.freelancerId) referenced.add(a.freelancerId);
  for (const c of contractList) referenced.add(c.freelancerId);
  for (const p of proposalRows) referenced.add(p.freelancerId);
  for (const i of inviteRows) referenced.add(i.freelancerId);
  const freelancers = await loadFreelancerBundles(db, Array.from(referenced));
  state.freelancers = freelancers;

  const userIds = new Set<string>([actor.id, ...participant.participantIds]);
  for (const f of freelancers) userIds.add(f.userId);
  for (const w of wsRows) userIds.add(w.ownerId);
  state.users = await loadUserSummaries(db, Array.from(userIds));
  return state;
}

async function bootstrapAdmin(db: Db, actor: SessionActor): Promise<AppState> {
  const state = emptyAppState();
  const [wsRows, subRows, flRows, jobRows, propRows, inviteRows, grantRows, approvalRows, disputeRows, connRows, userList, noteList] =
    await Promise.all([
      db.select().from(workspaces).orderBy(desc(workspaces.createdAt)),
      db.select().from(subscriptions),
      loadFreelancerBundles(db),
      db.select().from(jobBriefs).orderBy(desc(jobBriefs.createdAt)),
      db.select().from(proposals).orderBy(desc(proposals.createdAt)),
      db.select().from(invitations).orderBy(desc(invitations.createdAt)),
      db.select().from(grants).orderBy(desc(grants.createdAt)),
      db.select().from(approvals).orderBy(desc(approvals.createdAt)),
      db.select().from(disputes).orderBy(desc(disputes.createdAt)),
      db.select().from(connections).orderBy(desc(connections.createdAt)),
      db.select().from(users).orderBy(desc(users.createdAt)),
      notificationsFor(db, actor.id),
    ]);
  const workspaceIds = wsRows.map((w) => w.id);
  state.workspaces = wsRows.map(serializeWorkspace);
  state.subscriptions = subRows.map(serializeSubscription);
  state.freelancers = flRows;
  state.jobs = jobRows.map((row) => serializeJob(row));
  state.proposals = propRows.map(serializeProposal);
  state.invitations = inviteRows.map(serializeInvitation);
  state.grants = grantRows.map(serializeGrant);
  state.approvals = approvalRows.map(serializeApproval);
  state.disputes = disputeRows.map(serializeDispute);
  state.connections = connRows.map(serializeConnection);
  state.contracts = await loadContractsForWorkspaces(db, workspaceIds);
  state.users = userList.map((row) => {
    // Admins need plan/status/credits for management screens; credentials stay private.
    return serializeUser(row);
  });
  state.notifications = noteList;
  return state;
}

export async function buildBootstrap(actor: SessionActor): Promise<AppState> {
  const db = getDb();
  const state =
    actor.role === "owner"
      ? await bootstrapOwner(db, actor)
      : actor.role === "freelancer"
        ? await bootstrapFreelancer(db, actor)
        : await bootstrapAdmin(db, actor);
  return attachTransactionsAndAudit(db, actor, state);
}

export async function threadExists(db: Db, threadId: string) {
  const rows = await db.select({ id: threads.id }).from(threads).where(eq(threads.id, threadId)).limit(1);
  return !!rows[0];
}

