import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
  index,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export const roleEnum = pgEnum("user_role", ["owner", "freelancer", "admin"]);
export const userStatusEnum = pgEnum("user_status", ["active", "pending", "suspended"]);
export const planEnum = pgEnum("plan_type", ["starter", "growth", "scale"]);
export const platformEnum = pgEnum("platform_type", ["meta", "tiktok"]);
export const campaignStatusEnum = pgEnum("campaign_status", ["active", "paused", "draft", "pending_approval", "archived"]);
export const connectionStatusEnum = pgEnum("connection_status", ["connected", "needs_reauth", "disconnected"]);
export const connectionKindEnum = pgEnum("connection_kind", ["page", "profile", "ad_account", "tiktok_account"]);
export const connectionDriverEnum = pgEnum("connection_driver", ["sandbox", "live"]);
export const jobStatusEnum = pgEnum("job_status", ["open", "reviewing", "hired", "closed"]);
export const contractStatusEnum = pgEnum("contract_status", ["active", "completed", "disputed", "cancelled"]);
export const approvalStatusEnum = pgEnum("approval_status", ["pending", "approved", "rejected"]);
export const approvalTypeEnum = pgEnum("approval_type", ["new_campaign", "campaign_edit", "budget_change", "schedule_post"]);
export const deliverableStatusEnum = pgEnum("deliverable_status", ["submitted", "revision", "approved"]);
export const milestoneStatusEnum = pgEnum("milestone_status", ["pending", "submitted", "approved", "paid"]);
export const calendarChannelEnum = pgEnum("calendar_channel", ["instagram", "facebook", "tiktok"]);
export const calendarKindEnum = pgEnum("calendar_kind", ["organic", "ad"]);
export const calendarStatusEnum = pgEnum("calendar_status", ["draft", "scheduled", "published", "pending_approval", "failed", "cancelled"]);
export const vettingStatusEnum = pgEnum("vetting_status", ["approved", "pending", "rejected"]);
export const disputeStatusEnum = pgEnum("dispute_status", ["open", "resolved", "escalated"]);
export const reportStatusEnum = pgEnum("report_status", ["processing", "ready", "failed"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash"),
  role: roleEnum("role").notNull(),
  avatar: text("avatar"),
  title: text("title"),
  company: text("company"),
  plan: planEnum("plan"),
  status: userStatusEnum("status").notNull().default("active"),
  workspaceId: uuid("workspace_id").references((): AnyPgColumn => workspaces.id, { onDelete: "set null" }),
  freelancerProfileId: uuid("freelancer_profile_id").references((): AnyPgColumn => freelancerProfiles.id, { onDelete: "set null" }),
  aiCreditsUsed: integer("ai_credits_used").notNull().default(0),
  aiCreditsLimit: integer("ai_credits_limit").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("users_role_idx").on(t.role),
  index("users_status_idx").on(t.status),
]);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ownerId: uuid("owner_id").notNull().references((): AnyPgColumn => users.id),
  industry: text("industry"),
  timezone: text("timezone"),
  currency: text("currency").notNull().default("USD"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subscriptions = pgTable("subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  plan: planEnum("plan").notNull(),
  status: text("status").notNull().default("trialing"),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull().default("0"),
  currentPeriodEndsAt: timestamp("current_period_ends_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("subscriptions_workspace_id_idx").on(t.workspaceId)]);

export const connections = pgTable("connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  platform: platformEnum("platform").notNull(),
  kind: connectionKindEnum("kind").notNull(),
  name: text("name").notNull(),
  externalId: text("external_id").notNull(),
  status: connectionStatusEnum("status").notNull().default("connected"),
  driver: connectionDriverEnum("driver").notNull().default("sandbox"),
  accessTokenEncrypted: text("access_token_encrypted"),
  refreshTokenEncrypted: text("refresh_token_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  spend30d: numeric("spend_30d", { precision: 12, scale: 2 }).notNull().default("0"),
  scopes: jsonb("scopes").$type<string[]>(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  syncHistory: jsonb("sync_history").$type<Array<Record<string, unknown>>>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("connections_workspace_id_idx").on(t.workspaceId),
  index("connections_workspace_status_idx").on(t.workspaceId, t.status),
  uniqueIndex("connections_workspace_kind_external_unique").on(t.workspaceId, t.kind, t.externalId),
]);

/** Single-use OAuth state registry (replay prevention alongside encrypted state + HttpOnly cookie). */
export const oauthStates = pgTable("oauth_states", {
  id: uuid("id").primaryKey().defaultRandom(),
  stateHash: text("state_hash").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  platform: platformEnum("platform").notNull(),
  kind: connectionKindEnum("kind").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("oauth_states_state_hash_unique").on(t.stateHash),
  index("oauth_states_expires_at_idx").on(t.expiresAt),
]);

export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  connectionId: uuid("connection_id").references(() => connections.id),
  platform: platformEnum("platform").notNull(),
  name: text("name").notNull(),
  objective: text("objective").notNull(),
  status: campaignStatusEnum("status").notNull().default("draft"),
  dailyBudget: numeric("daily_budget", { precision: 12, scale: 2 }).notNull().default("0"),
  lifetimeBudget: numeric("lifetime_budget", { precision: 12, scale: 2 }),
  startsAt: date("starts_at"),
  endsAt: date("ends_at"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  revenue: numeric("revenue", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
  ctr: numeric("ctr", { precision: 8, scale: 4 }).notNull().default("0"),
  cpc: numeric("cpc", { precision: 12, scale: 4 }).notNull().default("0"),
  roas: numeric("roas", { precision: 12, scale: 4 }).notNull().default("0"),
  createdBy: text("created_by").notNull().default("owner"),
  createdById: uuid("created_by_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("campaigns_workspace_id_idx").on(t.workspaceId),
  index("campaigns_status_idx").on(t.status),
  index("campaigns_workspace_platform_status_idx").on(t.workspaceId, t.platform, t.status),
]);

export const adSets = pgTable("ad_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id),
  name: text("name").notNull(),
  targeting: text("targeting"),
  dailyBudget: numeric("daily_budget", { precision: 12, scale: 2 }).notNull().default("0"),
  status: campaignStatusEnum("status").notNull().default("draft"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  revenue: numeric("revenue", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
  roas: numeric("roas", { precision: 12, scale: 4 }).notNull().default("0"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ad_sets_campaign_id_idx").on(t.campaignId)]);

export const ads = pgTable("ads", {
  id: uuid("id").primaryKey().defaultRandom(),
  adSetId: uuid("ad_set_id").notNull().references(() => adSets.id),
  creativeId: uuid("creative_id").references(() => creatives.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  format: text("format").notNull().default("image"),
  headline: text("headline"),
  primaryText: text("primary_text"),
  destinationUrl: text("destination_url"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  revenue: numeric("revenue", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
  ctr: numeric("ctr", { precision: 8, scale: 4 }).notNull().default("0"),
  roas: numeric("roas", { precision: 12, scale: 4 }).notNull().default("0"),
  status: campaignStatusEnum("status").notNull().default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ads_ad_set_id_idx").on(t.adSetId)]);

export const metricPoints = pgTable("metric_points", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }),
  date: date("date").notNull(),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  revenue: numeric("revenue", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("metric_points_workspace_date_idx").on(t.workspaceId, t.date)]);

export const freelancerProfiles = pgTable("freelancer_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id).unique(),
  name: text("name").notNull(),
  avatar: text("avatar"),
  headline: text("headline"),
  bio: text("bio"),
  skills: jsonb("skills").$type<string[]>().notNull().default([]),
  platforms: jsonb("platforms").$type<string[]>().notNull().default([]),
  hourlyRate: numeric("hourly_rate", { precision: 12, scale: 2 }).notNull().default("0"),
  rating: numeric("rating", { precision: 4, scale: 2 }).notNull().default("0"),
  reviews: integer("reviews").notNull().default(0),
  completedJobs: integer("completed_jobs").notNull().default(0),
  location: text("location"),
  availability: text("availability"),
  verified: boolean("verified").notNull().default(false),
  publicVisible: boolean("public_visible").notNull().default(false),
  vetting: vettingStatusEnum("vetting").notNull().default("pending"),
  vettingReason: text("vetting_reason"),
  badges: jsonb("badges").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("freelancer_profiles_vetting_idx").on(t.vetting)]);

export const freelancerPackages = pgTable("freelancer_packages", {
  id: uuid("id").primaryKey().defaultRandom(),
  freelancerProfileId: uuid("freelancer_profile_id").notNull().references(() => freelancerProfiles.id),
  name: text("name").notNull(),
  price: numeric("price", { precision: 12, scale: 2 }).notNull().default("0"),
  detail: text("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const freelancerPortfolioItems = pgTable("freelancer_portfolio_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  freelancerProfileId: uuid("freelancer_profile_id").notNull().references(() => freelancerProfiles.id),
  title: text("title").notNull(),
  kind: text("kind").notNull().default("image"),
  hue: integer("hue").notNull().default(258),
  caption: text("caption"),
  path: text("path"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const jobBriefs = pgTable("job_briefs", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  ownerId: uuid("owner_id").notNull().references(() => users.id),
  title: text("title").notNull(),
  description: text("description"),
  skills: jsonb("skills").$type<string[]>().notNull().default([]),
  platforms: jsonb("platforms").$type<string[]>().notNull().default([]),
  attachments: jsonb("attachments").$type<unknown[] | null>(),
  budget: numeric("budget", { precision: 12, scale: 2 }).notNull().default("0"),
  durationDays: integer("duration_days").notNull().default(14),
  status: jobStatusEnum("status").notNull().default("open"),
  aiGenerated: boolean("ai_generated").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("job_briefs_workspace_id_idx").on(t.workspaceId),
  index("job_briefs_status_idx").on(t.status),
]);

export const proposals = pgTable("proposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobId: uuid("job_id").notNull().references(() => jobBriefs.id),
  freelancerId: uuid("freelancer_id").notNull().references(() => freelancerProfiles.id),
  cover: text("cover"),
  bid: numeric("bid", { precision: 12, scale: 2 }).notNull().default("0"),
  days: integer("days").notNull().default(7),
  status: text("status").notNull().default("sent"),
  attachments: jsonb("attachments").$type<unknown[]>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("proposals_job_freelancer_uidx").on(t.jobId, t.freelancerId),
  index("proposals_job_id_idx").on(t.jobId),
  index("proposals_freelancer_id_idx").on(t.freelancerId),
]);

export const invitations = pgTable("invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  freelancerId: uuid("freelancer_id").notNull().references(() => freelancerProfiles.id),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  jobId: uuid("job_id").references(() => jobBriefs.id),
  reason: text("reason"),
  status: text("status").notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contracts = pgTable("contracts", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  freelancerId: uuid("freelancer_id").notNull().references(() => freelancerProfiles.id),
  jobId: uuid("job_id").references(() => jobBriefs.id),
  title: text("title").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  terms: text("terms"),
  status: contractStatusEnum("status").notNull().default("active"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("contracts_workspace_id_idx").on(t.workspaceId)]);

export const milestones = pgTable("milestones", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").notNull().references(() => contracts.id),
  title: text("title").notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  status: milestoneStatusEnum("status").notNull().default("pending"),
  dueDate: date("due_date"),
  done: boolean("done").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("milestones_contract_id_idx").on(t.contractId)]);

export const transactions = pgTable("transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").references(() => contracts.id),
  workspaceId: uuid("workspace_id").references(() => workspaces.id),
  type: text("type").notNull(),
  status: text("status").notNull().default("pending"),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  currency: text("currency").notNull().default("USD"),
  providerReference: text("provider_reference"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("transactions_provider_reference_uidx").on(t.providerReference),
  index("transactions_workspace_id_idx").on(t.workspaceId),
  index("transactions_contract_id_idx").on(t.contractId),
]);

export const disputes = pgTable("disputes", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").notNull().references(() => contracts.id),
  openedBy: uuid("opened_by").notNull().references(() => users.id),
  reason: text("reason").notNull(),
  resolution: text("resolution"),
  status: disputeStatusEnum("status").notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const grants = pgTable("grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  freelancerId: uuid("freelancer_id").notNull().references(() => freelancerProfiles.id),
  accessEnabled: boolean("access_enabled").notNull().default(true),
  permissions: jsonb("permissions").$type<Record<string, boolean>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("grants_workspace_freelancer_uidx").on(t.workspaceId, t.freelancerId),
  index("grants_workspace_id_idx").on(t.workspaceId),
]);

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  freelancerId: uuid("freelancer_id").references(() => freelancerProfiles.id),
  createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
  decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  type: approvalTypeEnum("type").notNull(),
  title: text("title").notNull(),
  summary: text("summary"),
  beforePayload: jsonb("before_payload").$type<Record<string, unknown>>(),
  afterPayload: jsonb("after_payload").$type<Record<string, unknown>>(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: approvalStatusEnum("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("approvals_workspace_id_idx").on(t.workspaceId),
  index("approvals_status_idx").on(t.status),
]);

export const calendarItems = pgTable("calendar_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  creativeId: uuid("creative_id").references(() => creatives.id, { onDelete: "set null" }),
  date: date("date").notNull(),
  time: text("time").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  channel: calendarChannelEnum("channel").notNull(),
  kind: calendarKindEnum("kind").notNull().default("organic"),
  title: text("title").notNull(),
  caption: text("caption"),
  status: calendarStatusEnum("status").notNull().default("draft"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("calendar_items_workspace_date_idx").on(t.workspaceId, t.date),
  index("calendar_items_workspace_date_status_idx").on(t.workspaceId, t.date, t.status),
]);

export const publishingAttempts = pgTable("publishing_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  calendarItemId: uuid("calendar_item_id").notNull().references(() => calendarItems.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  status: text("status").notNull(),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("publishing_attempts_idempotency_key_unique").on(t.idempotencyKey)]);

export const creatives = pgTable("creatives", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  title: text("title").notNull(),
  caption: text("caption"),
  headline: text("headline"),
  hue: integer("hue").notNull().default(258),
  platform: calendarChannelEnum("platform").notNull(),
  kind: text("kind").notNull().default("generated"),
  path: text("path"),
  aspectRatio: text("aspect_ratio").notNull().default("4:5"),
  processingStatus: text("processing_status").notNull().default("ready"),
  mimeType: text("mime_type"),
  originalName: text("original_name"),
  sizeBytes: integer("size_bytes"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const copilotConversations = pgTable("copilot_conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("New chat"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("copilot_conversations_workspace_user_updated_idx").on(t.workspaceId, t.userId, t.updatedAt),
]);

export const chatMessages = pgTable("chat_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  userId: uuid("user_id").references(() => users.id),
  conversationId: uuid("conversation_id").references((): AnyPgColumn => copilotConversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  content: text("content").notNull(),
  cards: jsonb("cards").$type<unknown[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("chat_messages_workspace_user_created_idx").on(t.workspaceId, t.userId, t.createdAt),
  index("chat_messages_conversation_created_idx").on(t.conversationId, t.createdAt),
]);

export const aiCreditTransactions = pgTable("ai_credit_transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  workspaceId: uuid("workspace_id").references(() => workspaces.id),
  actorId: uuid("actor_id").references(() => users.id),
  type: text("type").notNull(),
  delta: integer("delta").notNull(),
  limitDelta: integer("limit_delta").notNull().default(0),
  usedAfter: integer("used_after").notNull(),
  limitAfter: integer("limit_after").notNull(),
  reason: text("reason").notNull(),
  provider: text("provider"),
  referenceId: uuid("reference_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("ai_credit_tx_user_created_idx").on(t.userId, t.createdAt),
  index("ai_credit_tx_workspace_created_idx").on(t.workspaceId, t.createdAt),
  index("ai_credit_tx_type_idx").on(t.type),
]);

export const threads = pgTable("threads", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id),
  jobId: uuid("job_id").references(() => jobBriefs.id, { onDelete: "set null" }),
  contractId: uuid("contract_id").references(() => contracts.id, { onDelete: "set null" }),
  participants: jsonb("participants").$type<string[]>().notNull().default([]),
  lastMessage: text("last_message"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const threadParticipants = pgTable("thread_participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  threadId: uuid("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
}, (t) => [uniqueIndex("thread_participants_thread_user_unique").on(t.threadId, t.userId)]);

export const directMessages = pgTable("direct_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  threadId: uuid("thread_id").notNull().references(() => threads.id),
  fromId: uuid("from_id").notNull().references(() => users.id),
  body: text("body"),
  attachmentPath: text("attachment_path"),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("direct_messages_thread_id_idx").on(t.threadId),
  index("direct_messages_thread_created_idx").on(t.threadId, t.createdAt),
]);

export const deliverables = pgTable("deliverables", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").notNull().references(() => contracts.id),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  freelancerId: uuid("freelancer_id").notNull().references(() => freelancerProfiles.id),
  title: text("title").notNull(),
  notes: text("notes"),
  status: deliverableStatusEnum("status").notNull().default("submitted"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
  currentVersion: integer("current_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deliverableVersions = pgTable("deliverable_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  deliverableId: uuid("deliverable_id").notNull().references(() => deliverables.id),
  version: integer("version").notNull().default(1),
  notes: text("notes"),
  filePath: text("file_path"),
  link: text("link"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("deliverable_versions_deliverable_version_uidx").on(t.deliverableId, t.version)]);

export const deliverableComments = pgTable("deliverable_comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  deliverableId: uuid("deliverable_id").notNull().references(() => deliverables.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const disputeEvents = pgTable("dispute_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  disputeId: uuid("dispute_id").notNull().references(() => disputes.id, { onDelete: "cascade" }),
  actorId: uuid("actor_id").notNull().references(() => users.id),
  status: text("status").notNull(),
  comment: text("comment").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("dispute_events_dispute_id_idx").on(t.disputeId)]);

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  title: text("title").notNull(),
  body: text("body"),
  href: text("href"),
  read: boolean("read").notNull().default(false),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("notifications_user_id_idx").on(t.userId), index("notifications_user_read_at_idx").on(t.userId, t.readAt)]);

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  dateFrom: date("date_from").notNull(),
  dateTo: date("date_to").notNull(),
  status: reportStatusEnum("status").notNull().default("ready"),
  path: text("path"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* Relations (minimal, for typed queries) */
export const usersRelations = relations(users, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [users.workspaceId], references: [workspaces.id] }),
  freelancerProfile: one(freelancerProfiles, { fields: [users.freelancerProfileId], references: [freelancerProfiles.id] }),
  notifications: many(notifications),
}));

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
  owner: one(users, { fields: [workspaces.ownerId], references: [users.id] }),
  campaigns: many(campaigns),
  connections: many(connections),
  grants: many(grants),
}));

export const campaignsRelations = relations(campaigns, ({ one, many }) => ({
  workspace: one(workspaces, { fields: [campaigns.workspaceId], references: [workspaces.id] }),
  adSets: many(adSets),
}));

export const adSetsRelations = relations(adSets, ({ one, many }) => ({
  campaign: one(campaigns, { fields: [adSets.campaignId], references: [campaigns.id] }),
  ads: many(ads),
}));

export const adsRelations = relations(ads, ({ one }) => ({
  adSet: one(adSets, { fields: [ads.adSetId], references: [adSets.id] }),
}));

export const contractsRelations = relations(contracts, ({ many, one }) => ({
  workspace: one(workspaces, { fields: [contracts.workspaceId], references: [workspaces.id] }),
  milestones: many(milestones),
  deliverables: many(deliverables),
  disputes: many(disputes),
}));

export const milestonesRelations = relations(milestones, ({ one }) => ({
  contract: one(contracts, { fields: [milestones.contractId], references: [contracts.id] }),
}));

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorId: uuid("actor_id").references(() => users.id),
  actorRole: text("actor_role"),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id"),
  workspaceId: uuid("workspace_id").references(() => workspaces.id),
  summary: text("summary"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audit_logs_entity_idx").on(t.entityType, t.entityId),
  index("audit_logs_workspace_idx").on(t.workspaceId),
  index("audit_logs_actor_idx").on(t.actorId),
  index("audit_logs_created_idx").on(t.createdAt),
  index("audit_logs_workspace_created_idx").on(t.workspaceId, t.createdAt),
]);

/**
 * Idempotency ledger for future real payment gateway webhooks.
 * Unique (provider, external_event_id) guarantees at-most-once processing even when gateways retry deliveries.
 * Standalone table (no FKs) — deliberately unused until a real provider + verifier is registered (never auto-populated by sandbox).
 */
export const paymentWebhookEvents = pgTable("payment_webhook_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  externalEventId: text("external_event_id").notNull(),
  eventType: text("event_type").notNull(),
  payloadSha256: text("payload_sha256").notNull(),
  reference: text("reference"),
  status: text("status").notNull().default("received"),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("payment_webhook_events_provider_event_uidx").on(t.provider, t.externalEventId),
  index("payment_webhook_events_reference_idx").on(t.reference),
]);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
}, (t) => [index("sessions_user_id_idx").on(t.userId), index("sessions_expires_at_idx").on(t.expiresAt)]);
