export type SkillKey = "media_buying" | "graphic_design" | "video_editing" | "copywriting";
export type PlatformKey = "meta" | "tiktok";
export type SocialChannel = "instagram" | "facebook" | "tiktok";

/** Workspace context passed to MarketingAI (mirrors legacy Workspace fields used by providers). */
export interface AiWorkspace {
  id: string;
  name: string;
  industry: string | null;
  currency: string;
  timezone: string | null;
}

/** Calling user context (credits are per-user, mirroring legacy User). */
export interface AiUser {
  id: string;
  name: string;
  role: string;
  aiCreditsUsed: number;
  aiCreditsLimit: number;
}

export interface AiCampaign {
  id: string;
  name: string;
  platform: PlatformKey;
  status: string;
  objective: string;
  dailyBudget: number;
  spend: number;
  revenue: number;
  clicks: number;
  impressions: number;
}

export interface AiFreelancerCandidate {
  id: string;
  userId: string;
  name: string;
  headline: string | null;
  rating: number;
  completedJobs: number;
  skills: string[];
  platforms: string[];
}

export interface PlanDraftItem {
  date: string;
  time: string;
  channel: SocialChannel;
  kind: "organic" | "ad";
  title: string;
  caption: string;
}

export interface CreativeDraft {
  title: string;
  caption: string;
  headline: string;
  platform: SocialChannel;
  aspect_ratio: string;
  kind: "generated";
  path: string | null;
  hue: number;
}

export interface MarketingAICard {
  kind: "metric" | "campaign" | "freelancer" | "plan" | "creative";
  title: string;
  body: string;
  meta?: Record<string, string>;
  href?: string;
  freelancerId?: string;
  creativeId?: string;
}

export interface MarketingAIResponse {
  content: string;
  cards?: MarketingAICard[];
  plan?: PlanDraftItem[];
  creative?: CreativeDraft;
}

export interface JobBriefResult {
  title: string;
  description: string;
  skills: SkillKey[];
  platforms: PlatformKey[];
  budget: number;
}

export interface GeneratedImage {
  path: string;
  hue: number;
  provider: string;
}

export type AiProviderEvent =
  | { type: "fallback"; operation: "respond" | "jobBrief"; reason: string; toProvider: "sandbox" };
