import "server-only";

import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/server/db/drizzle";
import { campaigns, freelancerProfiles, users } from "@/server/db/schema";
import { num } from "@/server/serializers";
import type { MarketingDataSource } from "./contracts";
import type { AiCampaign, AiFreelancerCandidate, PlatformKey } from "./types";

function mapCampaign(row: typeof campaigns.$inferSelect): AiCampaign {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform as PlatformKey,
    status: row.status,
    objective: row.objective,
    dailyBudget: num(row.dailyBudget),
    spend: num(row.spend),
    revenue: num(row.revenue),
    clicks: row.clicks,
    impressions: row.impressions,
  };
}

class DrizzleMarketingDataSource implements MarketingDataSource {
  async activeCampaigns(workspaceId: string): Promise<AiCampaign[]> {
    const rows = await getDb()
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.workspaceId, workspaceId), eq(campaigns.status, "active")))
      .orderBy(asc(campaigns.createdAt));
    return rows.map(mapCampaign);
  }

  async campaignsBySpendDesc(workspaceId: string, limit: number): Promise<AiCampaign[]> {
    const rows = await getDb()
      .select()
      .from(campaigns)
      .where(eq(campaigns.workspaceId, workspaceId))
      .orderBy(desc(campaigns.spend))
      .limit(limit);
    return rows.map(mapCampaign);
  }

  async allCampaigns(workspaceId: string): Promise<AiCampaign[]> {
    const rows = await getDb()
      .select()
      .from(campaigns)
      .where(eq(campaigns.workspaceId, workspaceId))
      .orderBy(asc(campaigns.createdAt));
    return rows.map(mapCampaign);
  }

  async approvedPublicFreelancers(): Promise<AiFreelancerCandidate[]> {
    const db = getDb();
    const rows = await db
      .select({
        profile: freelancerProfiles,
        userName: users.name,
      })
      .from(freelancerProfiles)
      .innerJoin(users, eq(users.id, freelancerProfiles.userId))
      .where(and(eq(freelancerProfiles.vetting, "approved"), eq(freelancerProfiles.publicVisible, true)));
    return rows.map(({ profile, userName }) => ({
      id: profile.id,
      userId: profile.userId,
      name: userName || profile.name,
      headline: profile.headline,
      rating: num(profile.rating),
      completedJobs: profile.completedJobs,
      skills: profile.skills ?? [],
      platforms: profile.platforms ?? [],
    }));
  }
}

export function getMarketingDataSource(): MarketingDataSource {
  return new DrizzleMarketingDataSource();
}
