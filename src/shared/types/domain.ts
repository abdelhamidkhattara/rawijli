export type Role = "owner" | "freelancer" | "admin";
export type Platform = "meta" | "tiktok";
export type CampaignStatus = "active" | "paused" | "draft" | "pending_approval" | "archived";
export type JobStatus = "open" | "reviewing" | "hired" | "closed";
export type ContractStatus = "active" | "completed" | "disputed" | "cancelled";
export type ApprovalStatus = "pending" | "approved" | "rejected";
export type DeliverableStatus = "submitted" | "revision" | "approved";
export type ConnectionStatus = "connected" | "needs_reauth" | "disconnected";
export type Skill = "media_buying" | "graphic_design" | "video_editing" | "copywriting";
export type Plan = "starter" | "growth" | "scale";

export type PermissionKey =
  | "view_analytics"
  | "draft_campaigns"
  | "schedule_posts"
  | "upload_creatives"
  | "adjust_budgets";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  avatar: string | null;
  title: string | null;
  company: string | null;
  plan: Plan | null;
  status: "active" | "pending" | "suspended";
  createdAt: string;
  workspaceId: string | null;
  freelancerId: string | null;
  aiCreditsUsed: number;
  aiCreditsLimit: number;
}

export interface SessionUser extends User {
  workspace?: Workspace | null;
  csrfToken?: string | null;
}

/** Directory-safe subset of a user (never includes email, credentials, tokens or AI credits). */
export type UserSummary = Pick<
  User,
  "id" | "name" | "role" | "avatar" | "title" | "company" | "workspaceId" | "freelancerId" | "status"
>;

export interface Workspace {
  id: string;
  name: string;
  ownerId: string;
  industry: string | null;
  timezone: string | null;
  currency: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Subscription {
  id: string;
  workspaceId: string;
  plan: Plan;
  status: string;
  amount?: number;
  currentPeriodEndsAt?: string | null;
  workspaceName?: string;
  ownerEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Connection {
  id: string;
  workspaceId: string;
  platform: Platform;
  kind: "page" | "profile" | "ad_account" | "tiktok_account";
  name: string;
  externalId: string;
  status: ConnectionStatus;
  lastSyncAt: string | null;
  spend30d: number;
  driver?: "sandbox" | "live";
  lastError?: string | null;
  tokenExpiresAt?: string | null;
  scopes?: string[];
  missingScopes?: string[];
  capabilities?: Record<string, boolean>;
  createdAt?: string;
}

export interface IntegrationStatus {
  meta: boolean;
  tiktok: boolean;
  ai: boolean;
  driver: string;
  aiDriver: string;
  metaDriver?: string;
  tiktokDriver?: string;
  integrationsDriver?: string;
}

export interface Campaign {
  id: string;
  workspaceId: string;
  connectionId: string | null;
  platform: Platform;
  name: string;
  objective: string;
  status: CampaignStatus;
  dailyBudget: number;
  lifetimeBudget?: number | null;
  startsAt?: string | null;
  endsAt?: string | null;
  spend: number;
  revenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cpc: number;
  roas: number;
  createdBy: "owner" | "freelancer" | "ai" | string;
  createdById: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface AdSet {
  id: string;
  campaignId: string;
  name: string;
  targeting: string | null;
  dailyBudget: number;
  status: CampaignStatus;
  spend: number;
  roas: number;
  createdAt?: string;
}

export interface Ad {
  id: string;
  adSetId: string;
  creativeId?: string | null;
  name: string;
  format: "image" | "video" | "carousel" | string;
  headline: string | null;
  primaryText: string | null;
  destinationUrl: string | null;
  spend: number;
  ctr: number;
  roas: number;
  status: CampaignStatus;
  createdAt?: string;
}

export interface MetricPoint {
  date: string;
  spend: number;
  revenue: number;
  impressions?: number;
  clicks?: number;
  conversions: number;
}

export interface FreelancerProfile {
  id: string;
  userId: string;
  name: string;
  avatar?: string | null;
  headline: string | null;
  bio: string | null;
  skills: Skill[];
  platforms: Platform[];
  hourlyRate: number;
  rating: number;
  reviews: number;
  completedJobs: number;
  location: string | null;
  availability: string | null;
  verified: boolean;
  publicVisible: boolean;
  vetting: "approved" | "pending" | "rejected";
  vettingReason?: string | null;
  badges: string[];
  packages: { id?: string; name: string; price: number; detail: string }[];
  portfolio: { id: string; title: string; kind: "image" | "video"; hue: number; caption: string; path?: string | null }[];
  createdAt?: string;
}

export interface JobBrief {
  id: string;
  workspaceId: string;
  ownerId: string;
  title: string;
  description: string | null;
  skills: Skill[];
  platforms?: Platform[];
  attachments?: unknown[] | null;
  budget: number;
  durationDays?: number;
  status: JobStatus;
  createdAt: string;
  aiGenerated: boolean;
  workspaceName?: string;
}

export interface Proposal {
  id: string;
  jobId: string;
  freelancerId: string;
  cover: string | null;
  bid: number;
  days: number;
  status: "sent" | "shortlisted" | "accepted" | "declined" | "withdrawn" | string;
  attachments?: unknown[] | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Invitation {
  id: string;
  freelancerId: string;
  workspaceId: string;
  jobId?: string | null;
  reason: string | null;
  status: "open" | "accepted" | "declined" | string;
  createdAt?: string;
}

export interface Milestone {
  id: string;
  contractId: string;
  title: string;
  amount: number;
  status: "pending" | "submitted" | "approved" | "paid";
  dueDate?: string | null;
  done: boolean;
}

export interface Contract {
  id: string;
  workspaceId: string;
  freelancerId: string;
  jobId?: string | null;
  title: string;
  amount: number;
  terms?: string | null;
  status: ContractStatus;
  startedAt: string;
  milestones: Milestone[];
}

export interface Grant {
  id: string;
  workspaceId: string;
  freelancerId: string;
  accessEnabled: boolean;
  permissions: Record<PermissionKey, boolean>;
  createdAt?: string;
  updatedAt?: string;
}

export interface Approval {
  id: string;
  workspaceId: string;
  freelancerId: string | null;
  type: "new_campaign" | "campaign_edit" | "budget_change" | "schedule_post";
  title: string;
  summary: string | null;
  payload: Record<string, unknown>;
  status: ApprovalStatus;
  createdById?: string | null;
  decidedById?: string | null;
  decidedAt?: string | null;
  beforePayload?: Record<string, unknown> | null;
  afterPayload?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt?: string;
}

export interface CalendarItem {
  id: string;
  workspaceId: string;
  creativeId?: string | null;
  date: string;
  time: string;
  timezone?: string;
  channel: "instagram" | "facebook" | "tiktok";
  kind: "organic" | "ad";
  title: string;
  caption: string | null;
  status: "draft" | "scheduled" | "published" | "pending_approval" | "failed" | "cancelled";
  publishedAt?: string | null;
  lastError?: string | null;
  createdBy: string | null;
  createdAt?: string;
}

export interface Creative {
  id: string;
  workspaceId: string;
  title: string;
  caption: string | null;
  headline: string | null;
  hue: number;
  platform: "instagram" | "facebook" | "tiktok";
  kind?: string;
  aspectRatio?: string;
  processingStatus?: string;
  path?: string | null;
  mimeType?: string | null;
  originalName?: string | null;
  sizeBytes?: number | null;
  createdBy?: string | null;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  workspaceId: string;
  userId?: string | null;
  role: "user" | "assistant";
  content: string;
  cards?: CopilotCard[];
  createdAt: string;
}

export interface CopilotCard {
  kind: "metric" | "campaign" | "freelancer" | "plan" | "creative";
  title: string;
  body: string;
  meta?: Record<string, string>;
  href?: string;
  freelancerId?: string;
  creativeId?: string;
}

export interface AiCreditTransaction {
  id: string;
  userId: string;
  workspaceId: string | null;
  actorId: string | null;
  type: string;
  delta: number;
  limitDelta: number;
  usedAfter: number;
  limitAfter: number;
  reason: string;
  provider: string | null;
  referenceId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface Thread {
  id: string;
  participants: string[];
  workspaceId: string | null;
  jobId?: string | null;
  contractId?: string | null;
  lastMessage: string | null;
  updatedAt: string;
  createdAt?: string;
}

export interface DirectMessage {
  id: string;
  threadId: string;
  fromId: string;
  body: string | null;
  attachmentPath?: string | null;
  readAt?: string | null;
  createdAt: string;
}

export interface DeliverableVersion {
  id: string;
  deliverableId: string;
  version: number;
  notes: string | null;
  filePath?: string | null;
  link?: string | null;
  createdAt: string;
}

export interface DeliverableComment {
  id: string;
  deliverableId: string;
  userId: string;
  body: string;
  createdAt: string;
}

export interface Deliverable {
  id: string;
  contractId: string;
  workspaceId: string;
  freelancerId: string;
  title: string;
  notes: string | null;
  status: DeliverableStatus;
  submittedAt: string;
  currentVersion: number;
  versions: DeliverableVersion[];
  comments: DeliverableComment[];
}

export interface DisputeEventRecord {
  id: string;
  disputeId: string;
  actorId: string | null;
  status: string;
  comment: string;
  createdAt: string;
}

export interface Dispute {
  id: string;
  contractId: string;
  openedBy: string;
  reason: string;
  resolution?: string | null;
  status: "open" | "resolved" | "escalated";
  events?: DisputeEventRecord[];
  createdAt?: string;
}

export interface Notification {
  id: string;
  userId: string;
  title: string;
  body: string | null;
  href: string | null;
  read: boolean;
  readAt?: string | null;
  createdAt: string;
}

export interface TransactionRecord {
  id: string;
  contractId: string | null;
  workspaceId: string | null;
  type: string;
  status: string;
  amount: number;
  currency: string;
  providerReference?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  workspaceId: string | null;
  summary: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AnalyticsTotals {
  spend: number;
  revenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
  roas: number;
  ctr: number;
  cpc: number;
  cpm: number;
}

export interface AnalyticsCampaign extends Campaign {
  cpm: number;
}

export interface AnalyticsResult {
  campaigns: AnalyticsCampaign[];
  series: Array<{
    date: string;
    spend: number;
    revenue: number;
    impressions: number;
    clicks: number;
    conversions: number;
  }>;
  kpis: AnalyticsTotals & { previous?: AnalyticsTotals };
  range: { from: string; to: string; previousFrom: string; previousTo: string };
}

export interface Report {
  id: string;
  workspaceId: string;
  userId: string;
  dateFrom: string;
  dateTo: string;
  status: "processing" | "ready" | "failed";
  path?: string | null;
  payload?: { format?: "csv" | "pdf"; [key: string]: unknown };
  createdAt: string;
}

export interface AppState {
  version: number;
  users: UserSummary[];
  workspaces: Workspace[];
  connections: Connection[];
  campaigns: Campaign[];
  adSets: AdSet[];
  ads: Ad[];
  series: Record<string, MetricPoint[]>;
  freelancers: FreelancerProfile[];
  jobs: JobBrief[];
  proposals: Proposal[];
  invitations: Invitation[];
  contracts: Contract[];
  grants: Grant[];
  approvals: Approval[];
  calendar: CalendarItem[];
  creatives: Creative[];
  chats: ChatMessage[];
  threads: Thread[];
  messages: DirectMessage[];
  deliverables: Deliverable[];
  disputes: Dispute[];
  notifications: Notification[];
  reports?: Report[];
  subscriptions?: Subscription[];
  transactions: TransactionRecord[];
  auditLogs: AuditLogRecord[];
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  items: T[];
  meta: PaginationMeta;
}
