export type Role = "owner" | "freelancer" | "admin";
export type Platform = "meta" | "tiktok";
export type CampaignStatus = "active" | "paused" | "draft" | "pending_approval";
export type JobStatus = "open" | "reviewing" | "hired" | "closed";
export type ContractStatus = "active" | "completed" | "disputed" | "cancelled";
export type ApprovalStatus = "pending" | "approved" | "rejected";
export type DeliverableStatus = "submitted" | "revision" | "approved";
export type ConnectionStatus = "connected" | "needs_reauth" | "disconnected";
export type Skill = "media_buying" | "graphic_design" | "video_editing" | "copywriting";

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
  password: string;
  role: Role;
  avatar: string;
  title?: string;
  company?: string;
  plan?: "starter" | "growth" | "scale";
  status: "active" | "pending" | "suspended";
  createdAt: string;
  workspaceId?: string;
  freelancerId?: string;
  aiCreditsUsed: number;
  aiCreditsLimit: number;
}

export interface Workspace {
  id: string;
  name: string;
  ownerId: string;
  industry: string;
  timezone: string;
  currency: string;
}

export interface Connection {
  id: string;
  workspaceId: string;
  platform: Platform;
  kind: "page" | "profile" | "ad_account" | "tiktok_account";
  name: string;
  externalId: string;
  status: ConnectionStatus;
  lastSyncAt: string;
  spend30d: number;
  driver?: "sandbox" | "live";
  lastError?: string | null;
  tokenExpiresAt?: string | null;
}

export interface IntegrationStatus {
  meta: boolean;
  tiktok: boolean;
  ai: boolean;
  driver: string;
  aiDriver: string;
}

export interface Campaign {
  id: string;
  workspaceId: string;
  platform: Platform;
  name: string;
  objective: string;
  status: CampaignStatus;
  dailyBudget: number;
  spend: number;
  revenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cpc: number;
  roas: number;
  createdBy: "owner" | "freelancer" | "ai";
  createdById: string;
}

export interface AdSet {
  id: string;
  campaignId: string;
  name: string;
  targeting: string;
  dailyBudget: number;
  status: CampaignStatus;
  spend: number;
  roas: number;
}

export interface Ad {
  id: string;
  adSetId: string;
  name: string;
  format: "image" | "video" | "carousel";
  headline: string;
  primaryText: string;
  spend: number;
  ctr: number;
  roas: number;
  status: CampaignStatus;
}

export interface MetricPoint {
  date: string;
  spend: number;
  revenue: number;
  conversions: number;
}

export interface FreelancerProfile {
  id: string;
  userId: string;
  name: string;
  avatar?: string;
  headline: string;
  bio: string;
  skills: Skill[];
  platforms: Platform[];
  hourlyRate: number;
  rating: number;
  reviews: number;
  completedJobs: number;
  location: string;
  availability: string;
  verified: boolean;
  publicVisible: boolean;
  vetting: "approved" | "pending" | "rejected";
  vettingReason?: string | null;
  badges: string[];
  packages: { id?: string; name: string; price: number; detail: string }[];
  portfolio: { id: string; title: string; kind: "image" | "video"; hue: number; caption: string; path?: string | null }[];
}

export interface JobBrief {
  id: string;
  workspaceId: string;
  ownerId: string;
  title: string;
  description: string;
  skills: Skill[];
  budget: number;
  status: JobStatus;
  createdAt: string;
  aiGenerated: boolean;
}

export interface Proposal {
  id: string;
  jobId: string;
  freelancerId: string;
  cover: string;
  bid: number;
  days: number;
  status: "sent" | "shortlisted" | "accepted" | "declined";
}

export interface Invitation {
  id: string;
  freelancerId: string;
  workspaceId: string;
  reason: string;
  status: "open" | "accepted" | "declined";
}

export interface Milestone {
  id: string;
  contractId: string;
  title: string;
  amount: number;
  status: "pending" | "submitted" | "approved" | "paid";
  dueDate?: string;
  done: boolean;
}

export interface Contract {
  id: string;
  workspaceId: string;
  freelancerId: string;
  jobId?: string;
  title: string;
  amount: number;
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
}

export interface Approval {
  id: string;
  workspaceId: string;
  freelancerId: string;
  type: "new_campaign" | "budget_change" | "schedule_post";
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  status: ApprovalStatus;
  createdAt: string;
}

export interface CalendarItem {
  id: string;
  workspaceId: string;
  date: string;
  time: string;
  channel: "instagram" | "facebook" | "tiktok";
  kind: "organic" | "ad";
  title: string;
  caption: string;
  status: "draft" | "scheduled" | "published" | "pending_approval";
  createdBy: string;
}

export interface Creative {
  id: string;
  workspaceId: string;
  title: string;
  caption: string;
  headline: string;
  hue: number;
  platform: "instagram" | "facebook" | "tiktok";
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  workspaceId: string;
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
}

export interface Thread {
  id: string;
  participants: string[];
  workspaceId?: string;
  lastMessage: string;
  updatedAt: string;
}

export interface DirectMessage {
  id: string;
  threadId: string;
  fromId: string;
  body: string;
  attachmentPath?: string | null;
  createdAt: string;
}

export interface DeliverableVersion {
  id: string;
  deliverableId: string;
  version: number;
  notes: string;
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
  notes: string;
  status: DeliverableStatus;
  submittedAt: string;
  currentVersion: number;
  versions: DeliverableVersion[];
  comments: DeliverableComment[];
}

export interface Dispute {
  id: string;
  contractId: string;
  openedBy: string;
  reason: string;
  status: "open" | "resolved" | "escalated";
}

export interface Notification {
  id: string;
  userId: string;
  title: string;
  body: string;
  href: string;
  read: boolean;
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
  series: Array<{ date: string; spend: number; revenue: number; impressions: number; clicks: number; conversions: number }>;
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
  payload?: { format?: "csv" | "pdf" };
  createdAt: string;
}

export interface AppState {
  version: number;
  users: User[];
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
}
