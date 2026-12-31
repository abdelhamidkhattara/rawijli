import type { ConnectionKind } from "./types";

export const CONNECTION_KINDS = ["page", "profile", "ad_account", "tiktok_account"] as const;

export interface SandboxCatalogItem {
  externalId: string;
  name: string;
  platform: "meta" | "tiktok";
  scopes: string[];
}

/**
 * Preserves rawijli-next's tested sandbox catalog IDs (asserted by scripts/api-smoke.mjs)
 * and attaches legacy Sandbox connector scope labels for the contract accounts() port.
 */
export const SANDBOX_CATALOG: Record<ConnectionKind, SandboxCatalogItem[]> = {
  ad_account: [
    {
      externalId: "act_sandbox_meta_001",
      name: "Sandbox Meta ad account",
      platform: "meta",
      scopes: ["read_insights", "publish_content"],
    },
    {
      externalId: "act_sandbox_meta_002",
      name: "Sandbox Meta ad account · retargeting",
      platform: "meta",
      scopes: ["read_insights", "publish_content"],
    },
  ],
  page: [
    {
      externalId: "page_sandbox_fb_001",
      name: "Sandbox Facebook Page",
      platform: "meta",
      scopes: ["pages_show_list", "pages_manage_posts", "read_insights", "publish_content"],
    },
  ],
  profile: [
    {
      externalId: "ig_sandbox_profile_001",
      name: "Sandbox Instagram profile",
      platform: "meta",
      scopes: ["instagram_basic", "instagram_content_publish", "publish_content"],
    },
  ],
  tiktok_account: [
    {
      externalId: "tt_sandbox_account_001",
      name: "Sandbox TikTok account",
      platform: "tiktok",
      scopes: ["user.info", "video.publish"],
    },
  ],
};

export const KIND_PLATFORM: Record<ConnectionKind, "meta" | "tiktok"> = {
  page: "meta",
  profile: "meta",
  ad_account: "meta",
  tiktok_account: "tiktok",
};

export const KINDS_FOR_PLATFORM = {
  meta: ["page", "profile", "ad_account"],
  tiktok: ["tiktok_account"],
} as const;
