import "server-only";

import type { InferSelectModel } from "drizzle-orm";
import type * as schema from "@/server/db/schema";
import type {
  Ad,
  AdSet,
  Approval,
  CalendarItem,
  Campaign,
  ChatMessage,
  Connection,
  Contract,
  CopilotCard,
  Creative,
  Deliverable,
  DeliverableComment,
  DeliverableVersion,
  DirectMessage,
  Dispute,
  FreelancerProfile,
  Grant,
  Invitation,
  JobBrief,
  MetricPoint,
  Milestone,
  Notification,
  Proposal,
  Report,
  Subscription,
  Thread,
  User,
  Workspace,
} from "@/shared/types/domain";
import { normalizePermissions } from "@/server/authz/permissions";

type UserRow = InferSelectModel<typeof schema.users>;
type WorkspaceRow = InferSelectModel<typeof schema.workspaces>;
type ConnectionRow = InferSelectModel<typeof schema.connections>;
type CampaignRow = InferSelectModel<typeof schema.campaigns>;
type AdSetRow = InferSelectModel<typeof schema.adSets>;
type AdRow = InferSelectModel<typeof schema.ads>;
type MetricPointRow = InferSelectModel<typeof schema.metricPoints>;
type FreelancerRow = InferSelectModel<typeof schema.freelancerProfiles>;
type PackageRow = InferSelectModel<typeof schema.freelancerPackages>;
type PortfolioRow = InferSelectModel<typeof schema.freelancerPortfolioItems>;
type GrantRow = InferSelectModel<typeof schema.grants>;
type ApprovalRow = InferSelectModel<typeof schema.approvals>;
type CalendarRow = InferSelectModel<typeof schema.calendarItems>;
type CreativeRow = InferSelectModel<typeof schema.creatives>;
type ChatRow = InferSelectModel<typeof schema.chatMessages>;
type ThreadRow = InferSelectModel<typeof schema.threads>;
type DirectMessageRow = InferSelectModel<typeof schema.directMessages>;
type DeliverableRow = InferSelectModel<typeof schema.deliverables>;
type DeliverableVersionRow = InferSelectModel<typeof schema.deliverableVersions>;
type DeliverableCommentRow = InferSelectModel<typeof schema.deliverableComments>;
type JobRow = InferSelectModel<typeof schema.jobBriefs>;
type ProposalRow = InferSelectModel<typeof schema.proposals>;
type InvitationRow = InferSelectModel<typeof schema.invitations>;
type ContractRow = InferSelectModel<typeof schema.contracts>;
type MilestoneRow = InferSelectModel<typeof schema.milestones>;
type DisputeRow = InferSelectModel<typeof schema.disputes>;
type NotificationRow = InferSelectModel<typeof schema.notifications>;
type ReportRow = InferSelectModel<typeof schema.reports>;
type SubscriptionRow = InferSelectModel<typeof schema.subscriptions>;
type TransactionRow = InferSelectModel<typeof schema.transactions>;
type AuditLogRow = InferSelectModel<typeof schema.auditLogs>;
type AiCreditTxRow = InferSelectModel<typeof schema.aiCreditTransactions>;

export function num(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function iso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function serializeUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    avatar: row.avatar,
    title: row.title,
    company: row.company,
    plan: row.plan,
    status: row.status,
    createdAt: iso(row.createdAt),
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerProfileId,
    aiCreditsUsed: row.aiCreditsUsed,
    aiCreditsLimit: row.aiCreditsLimit,
  };
}

export function serializeWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.ownerId,
    industry: row.industry,
    timezone: row.timezone,
    currency: row.currency,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function serializeSubscription(row: SubscriptionRow): Subscription {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    plan: row.plan,
    status: row.status,
    amount: num(row.amount),
    currentPeriodEndsAt: isoOrNull(row.currentPeriodEndsAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** Never exposes access/refresh tokens or any secret column. */
export function serializeConnection(row: ConnectionRow): Connection {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    platform: row.platform,
    kind: row.kind,
    name: row.name,
    externalId: row.externalId,
    status: row.status,
    lastSyncAt: isoOrNull(row.lastSyncAt),
    spend30d: num(row.spend30d),
    driver: row.driver,
    lastError: row.lastError,
    tokenExpiresAt: isoOrNull(row.tokenExpiresAt),
    scopes: Array.isArray(row.scopes) ? row.scopes.filter((s): s is string => typeof s === "string") : [],
    missingScopes: Array.isArray(row.metadata?.missing_scopes)
      ? (row.metadata?.missing_scopes as unknown[]).filter((s): s is string => typeof s === "string")
      : [],
    capabilities:
      row.metadata?.capabilities && typeof row.metadata.capabilities === "object" && !Array.isArray(row.metadata.capabilities)
        ? Object.fromEntries(
            Object.entries(row.metadata.capabilities as Record<string, unknown>).filter(
              (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
            ),
          )
        : {},
    createdAt: iso(row.createdAt),
  };
}

export function serializeCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    connectionId: row.connectionId,
    platform: row.platform,
    name: row.name,
    objective: row.objective,
    status: row.status,
    dailyBudget: num(row.dailyBudget),
    lifetimeBudget: row.lifetimeBudget !== null && row.lifetimeBudget !== undefined ? num(row.lifetimeBudget) : null,
    startsAt: row.startsAt ?? null,
    endsAt: row.endsAt ?? null,
    spend: num(row.spend),
    revenue: num(row.revenue),
    impressions: row.impressions,
    clicks: row.clicks,
    conversions: row.conversions,
    ctr: num(row.ctr),
    cpc: num(row.cpc),
    roas: num(row.roas),
    createdBy: row.createdBy,
    createdById: row.createdById,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function serializeAdSet(row: AdSetRow): AdSet {
  return {
    id: row.id,
    campaignId: row.campaignId,
    name: row.name,
    targeting: row.targeting,
    dailyBudget: num(row.dailyBudget),
    status: row.status,
    spend: num(row.spend),
    roas: num(row.roas),
    createdAt: iso(row.createdAt),
  };
}

export function serializeAd(row: AdRow): Ad {
  return {
    id: row.id,
    adSetId: row.adSetId,
    creativeId: row.creativeId ?? null,
    name: row.name,
    format: row.format,
    headline: row.headline,
    primaryText: row.primaryText,
    destinationUrl: row.destinationUrl,
    spend: num(row.spend),
    ctr: num(row.ctr),
    roas: num(row.roas),
    status: row.status,
    createdAt: iso(row.createdAt),
  };
}

export function serializeMetricPoint(row: MetricPointRow): MetricPoint {
  return {
    date: row.date,
    spend: num(row.spend),
    revenue: num(row.revenue),
    impressions: row.impressions,
    clicks: row.clicks,
    conversions: row.conversions,
  };
}

export function serializeFreelancer(
  row: FreelancerRow,
  packages: PackageRow[] = [],
  portfolio: PortfolioRow[] = [],
  avatar?: string | null,
): FreelancerProfile {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    avatar: row.avatar ?? avatar ?? null,
    headline: row.headline,
    bio: row.bio,
    skills: (row.skills ?? []) as FreelancerProfile["skills"],
    platforms: (row.platforms ?? []) as FreelancerProfile["platforms"],
    hourlyRate: num(row.hourlyRate),
    rating: num(row.rating),
    reviews: row.reviews,
    completedJobs: row.completedJobs,
    location: row.location,
    availability: row.availability,
    verified: row.verified,
    publicVisible: row.publicVisible,
    vetting: row.vetting,
    vettingReason: row.vettingReason,
    badges: row.badges ?? [],
    packages: packages.map((pkg) => ({ id: pkg.id, name: pkg.name, price: num(pkg.price), detail: pkg.detail ?? "" })),
    portfolio: portfolio.map((item) => ({
      id: item.id,
      title: item.title,
      kind: (item.kind === "video" ? "video" : "image") as "image" | "video",
      hue: item.hue,
      caption: item.caption ?? "",
      path: item.path,
    })),
    createdAt: iso(row.createdAt),
  };
}

export function serializeGrant(row: GrantRow): Grant {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerId,
    accessEnabled: row.accessEnabled,
    permissions: normalizePermissions(row.permissions),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function serializeApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerId,
    type: row.type,
    title: row.title,
    summary: row.summary,
    payload: row.payload ?? {},
    status: row.status,
    createdById: row.createdById ?? null,
    decidedById: row.decidedById ?? null,
    decidedAt: isoOrNull(row.decidedAt),
    beforePayload: row.beforePayload ?? null,
    afterPayload: row.afterPayload ?? null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function serializeCalendarItem(row: CalendarRow): CalendarItem {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    creativeId: row.creativeId ?? null,
    date: row.date,
    time: row.time,
    timezone: row.timezone ?? "UTC",
    channel: row.channel,
    kind: row.kind,
    title: row.title,
    caption: row.caption,
    status: row.status,
    publishedAt: isoOrNull(row.publishedAt),
    lastError: row.lastError ?? null,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  };
}

export function serializeCreative(row: CreativeRow): Creative {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    title: row.title,
    caption: row.caption,
    headline: row.headline,
    hue: row.hue,
    platform: row.platform,
    kind: row.kind,
    path: row.path,
    aspectRatio: row.aspectRatio,
    processingStatus: row.processingStatus,
    mimeType: row.mimeType,
    originalName: row.originalName,
    sizeBytes: row.sizeBytes,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  };
}

export function serializeChatMessage(row: ChatRow): ChatMessage {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId ?? null,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content,
    cards: (row.cards ?? []) as CopilotCard[],
    createdAt: iso(row.createdAt),
  };
}

export function serializeAiCreditTransaction(row: AiCreditTxRow) {
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    actorId: row.actorId,
    type: row.type,
    delta: row.delta,
    limitDelta: row.limitDelta,
    usedAfter: row.usedAfter,
    limitAfter: row.limitAfter,
    reason: row.reason,
    provider: row.provider,
    referenceId: row.referenceId,
    metadata: row.metadata ?? {},
    createdAt: iso(row.createdAt),
  };
}

export function serializeThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    participants: row.participants ?? [],
    workspaceId: row.workspaceId,
    jobId: row.jobId ?? null,
    contractId: row.contractId ?? null,
    lastMessage: row.lastMessage,
    updatedAt: iso(row.updatedAt),
    createdAt: iso(row.createdAt),
  };
}

export function serializeDirectMessage(row: DirectMessageRow): DirectMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    fromId: row.fromId,
    body: row.body,
    attachmentPath: row.attachmentPath,
    readAt: isoOrNull(row.readAt),
    createdAt: iso(row.createdAt),
  };
}

export function serializeDeliverableVersion(row: DeliverableVersionRow): DeliverableVersion {
  return {
    id: row.id,
    deliverableId: row.deliverableId,
    version: row.version,
    notes: row.notes,
    filePath: row.filePath,
    link: row.link,
    createdAt: iso(row.createdAt),
  };
}

export function serializeDeliverableComment(row: DeliverableCommentRow): DeliverableComment {
  return {
    id: row.id,
    deliverableId: row.deliverableId,
    userId: row.userId,
    body: row.body,
    createdAt: iso(row.createdAt),
  };
}

export function serializeDeliverable(
  row: DeliverableRow,
  versions: DeliverableVersionRow[],
  comments: DeliverableCommentRow[],
): Deliverable {
  return {
    id: row.id,
    contractId: row.contractId,
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerId,
    title: row.title,
    notes: row.notes,
    status: row.status,
    submittedAt: iso(row.submittedAt),
    currentVersion: row.currentVersion,
    versions: versions.map(serializeDeliverableVersion),
    comments: comments.map(serializeDeliverableComment),
  };
}

export function serializeJob(row: JobRow, workspaceName?: string): JobBrief {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    ownerId: row.ownerId,
    title: row.title,
    description: row.description,
    skills: (row.skills ?? []) as JobBrief["skills"],
    platforms: (row.platforms ?? []) as NonNullable<JobBrief["platforms"]>,
    attachments: (row.attachments ?? null) as JobBrief["attachments"],
    budget: num(row.budget),
    durationDays: row.durationDays,
    status: row.status,
    createdAt: iso(row.createdAt),
    aiGenerated: row.aiGenerated,
    ...(workspaceName !== undefined ? { workspaceName } : {}),
  };
}

export function serializeProposal(row: ProposalRow): Proposal {
  return {
    id: row.id,
    jobId: row.jobId,
    freelancerId: row.freelancerId,
    cover: row.cover,
    bid: num(row.bid),
    days: row.days,
    status: row.status,
    attachments: row.attachments ?? null,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function serializeInvitation(row: InvitationRow): Invitation {
  return {
    id: row.id,
    freelancerId: row.freelancerId,
    workspaceId: row.workspaceId,
    jobId: row.jobId,
    reason: row.reason,
    status: row.status,
    createdAt: iso(row.createdAt),
  };
}

export function serializeMilestone(row: MilestoneRow): Milestone {
  return {
    id: row.id,
    contractId: row.contractId,
    title: row.title,
    amount: num(row.amount),
    status: row.status,
    dueDate: row.dueDate,
    done: row.done,
  };
}

export function serializeContract(row: ContractRow, milestoneRows: MilestoneRow[]): Contract {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    freelancerId: row.freelancerId,
    jobId: row.jobId,
    title: row.title,
    amount: num(row.amount),
    terms: row.terms ?? null,
    status: row.status,
    startedAt: iso(row.startedAt),
    milestones: milestoneRows.map(serializeMilestone),
  };
}

export function serializeTransaction(row: TransactionRow) {
  return {
    id: row.id,
    contractId: row.contractId,
    workspaceId: row.workspaceId,
    type: row.type,
    status: row.status,
    amount: num(row.amount),
    currency: row.currency,
    providerReference: row.providerReference ?? null,
    metadata: row.metadata ?? {},
    createdAt: iso(row.createdAt),
  };
}

export function serializeAuditLog(row: AuditLogRow) {
  return {
    id: row.id,
    actorId: row.actorId,
    actorRole: row.actorRole,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    workspaceId: row.workspaceId,
    summary: row.summary,
    metadata: row.metadata ?? {},
    createdAt: iso(row.createdAt),
  };
}

export function serializeDispute(row: DisputeRow): Dispute {
  return {
    id: row.id,
    contractId: row.contractId,
    openedBy: row.openedBy,
    reason: row.reason,
    resolution: row.resolution ?? null,
    status: row.status,
    createdAt: iso(row.createdAt),
  };
}

export function serializeNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    body: row.body,
    href: row.href,
    read: row.read,
    readAt: isoOrNull(row.readAt),
    createdAt: iso(row.createdAt),
  };
}

export function serializeReport(row: ReportRow): Report {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    dateFrom: row.dateFrom,
    dateTo: row.dateTo,
    status: row.status,
    path: row.path ?? null,
    payload: row.payload ?? {},
    createdAt: iso(row.createdAt),
  };
}

export function serializeDisputeEvent(row: typeof schema.disputeEvents.$inferSelect) {
  return {
    id: row.id,
    disputeId: row.disputeId,
    actorId: row.actorId,
    status: row.status,
    comment: row.comment,
    createdAt: iso(row.createdAt),
  };
}
