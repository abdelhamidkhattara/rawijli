import "server-only";

import type { ImageGenerator, MarketingAI, MarketingDataSource } from "../contracts";
import { phpNumberFormat, round2 } from "../format";
import type { AiCampaign, MarketingAIResponse, PlanDraftItem, SkillKey } from "../types";

/** PHP round(x, 2) formatted like PHP string interpolation (1.5 -> "1.5", 0.81 -> "0.81"). */
function phpRoundStr(value: number): string {
  return String(round2(value));
}

function todayPlusDaysIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Exact port of App\Providers\Sandbox\SandboxMarketingAI — the intended local development provider.
 * Responses are real deterministic outputs computed from the workspace's live DB campaigns.
 */
export class SandboxMarketingAI implements MarketingAI {
  constructor(
    private readonly images: ImageGenerator,
    private readonly data: MarketingDataSource,
  ) {}

  async respond(workspace: { id: string; name: string }, _user: { id: string }, message: string): Promise<MarketingAIResponse> {
    const campaigns = await this.data.activeCampaigns(workspace.id);
    const computed = campaigns.map((c) => ({ campaign: c, computedRoas: c.spend > 0 ? c.revenue / c.spend : 0 }));
    const worst = computed.slice().sort((a, b) => a.computedRoas - b.computedRoas)[0]?.campaign ?? null;
    const best = computed.slice().sort((a, b) => b.computedRoas - a.computedRoas)[0]?.campaign ?? null;
    const worstRoas = worst ? (worst.spend > 0 ? worst.revenue / worst.spend : 0) : 0;

    const q = message.toLowerCase();
    const includesAny = (words: string[]) => words.some((w) => q.includes(w));
    const cards: MarketingAIResponse["cards"] = [];
    let plan: PlanDraftItem[] | null = null;
    let creative: MarketingAIResponse["creative"] | null = null;
    let content: string;

    if (includesAny(["wast", "kill", "pause", "audit", "leak"])) {
      if (!worst) {
        return { content: "There are no active campaigns to audit yet. Connect an account or create a campaign first.", cards: [] };
      }
      const roas = round2(worstRoas);
      const bestName = best && best.id !== worst.id ? best.name : "a controlled retargeting test";
      content = `${worst.name} is the weakest active campaign: $${phpNumberFormat(worst.spend)} spend at ${phpRoundStr(roas)}x ROAS and ${phpRoundStr(this.ctr(worst))}% CTR. Reduce or pause it, then validate a smaller test before moving budget into ${bestName}.`;
      cards.push({
        kind: "campaign",
        title: worst.name,
        body: `ROAS ${phpRoundStr(roas)}x · Spend $${phpNumberFormat(worst.spend)} · CTR ${phpRoundStr(this.ctr(worst))}%`,
        meta: { campaignId: worst.id, action: "Review budget" },
        href: `/app/ads?campaign=${worst.id}`,
      });
      await this.addFreelancerCard(cards, worst.platform, "media_buying", "A media buyer can rebuild this campaign inside your approval workflow.");
    } else if (includesAny(["plan", "2-week", "two week", "calendar", "schedule"])) {
      content = "I prepared a 14-day sandbox plan using eight staggered drafts. Review each item before scheduling; nothing has been published.";
      const channels: Array<PlanDraftItem["channel"]> = ["instagram", "tiktok", "facebook", "instagram"];
      plan = Array.from({ length: 8 }, (_, i) => ({
        date: todayPlusDaysIso(i * 2),
        time: i % 2 ? "18:00" : "10:00",
        channel: channels[i % 4],
        kind: i % 3 === 0 ? ("ad" as const) : ("organic" as const),
        title: i % 3 === 0 ? "Returning visitor offer" : `${workspace.name} content beat ${i + 1}`,
        caption: "A useful product proof point, one clear call to action, and no unsupported claims.",
      }));
      cards.push({ kind: "plan", title: "14-day draft plan", body: "8 reviewable drafts across Instagram, Facebook, and TikTok." });
    } else if (includesAny(["image", "creative", "caption", "copy", "design"])) {
      const headline = "A clearer reason to choose " + workspace.name;
      const image = await this.images.generate(workspace.id, headline, "4:5");
      creative = {
        title: "Sandbox concept · " + workspace.name,
        caption: "Show the customer problem, demonstrate the product, and finish with one specific next step.",
        headline,
        platform: "instagram",
        aspect_ratio: "4:5",
        kind: "generated",
        path: image.path,
        hue: image.hue,
      };
      content = "I created a sandbox SVG concept and editable caption. It is stored in your creative library; it is not a claim of external AI image generation.";
      cards.push({ kind: "creative", title: creative.title, body: creative.caption });
      await this.addFreelancerCard(cards, "meta", "graphic_design", "A designer can turn this concept into a production-ready creative system.");
    } else if (includesAny(["freelancer", "hire", "editor", "designer", "buyer"])) {
      const platform = worst?.platform ?? "meta";
      const skill: SkillKey = includesAny(["editor", "designer"]) ? "video_editing" : "media_buying";
      content = "I ranked approved freelancers by the requested skill, platform fit, rating, and completed work. Review their packages before hiring.";
      await this.addFreelancerCard(cards, platform, skill, "Best available match for this workspace need.");
    } else {
      const spend = campaigns.reduce((s, c) => s + c.spend, 0);
      const revenue = campaigns.reduce((s, c) => s + c.revenue, 0);
      const clicks = campaigns.reduce((s, c) => s + c.clicks, 0);
      const impressions = campaigns.reduce((s, c) => s + c.impressions, 0);
      const blended = spend > 0 ? round2(revenue / spend) : 0;
      content = campaigns.length === 0
        ? "Your workspace has no active campaign metrics yet. Connect a sandbox account or create a campaign, then ask for an audit or plan."
        : `Across active campaigns: $${phpNumberFormat(spend)} spend, $${phpNumberFormat(revenue)} attributed revenue, and ${phpRoundStr(blended)}x blended ROAS. Ask for a waste audit, creative, plan, or freelancer match.`;
      cards.push({
        kind: "metric",
        title: "Blended ROAS",
        body: `${phpRoundStr(blended)}x`,
        meta: {
          spend: `$${phpNumberFormat(spend)}`,
          revenue: `$${phpNumberFormat(revenue)}`,
          ctr: `${phpRoundStr(impressions ? round2((clicks / impressions) * 100) : 0)}%`,
        },
      });
    }

    const result: MarketingAIResponse = { content, cards };
    if (plan !== null) result.plan = plan;
    if (creative !== null) result.creative = creative;
    return result;
  }

  async jobBrief(workspace: { id: string; name: string }): Promise<Awaited<ReturnType<MarketingAI["jobBrief"]>>> {
    const campaigns = await this.data.activeCampaigns(workspace.id);
    const worst = campaigns
      .slice()
      .sort((a, b) => (a.spend > 0 ? a.revenue / a.spend : 0) - (b.spend > 0 ? b.revenue / b.spend : 0))[0] ?? null;

    if (!worst) {
      return {
        title: "Marketing account audit for " + workspace.name,
        description: "Review the workspace, establish a measurement baseline, and propose a prioritized two-week testing plan. All campaign changes require owner approval.",
        skills: ["media_buying"],
        platforms: ["meta", "tiktok"],
        budget: 900,
      };
    }
    const roas = worst.spend > 0 ? round2(worst.revenue / worst.spend) : 0;
    return {
      title: `Improve ${worst.platform} performance for ${workspace.name}`,
      description: `Audit ${worst.name}, currently at ${phpRoundStr(roas)}x ROAS on $${phpNumberFormat(worst.spend)} spend. Document wasted spend, propose campaign and creative tests, and submit all changes through the owner approval queue.`,
      skills: ["media_buying"],
      platforms: [worst.platform],
      budget: Math.max(500, Math.round(worst.dailyBudget * 14)),
    };
  }

  private ctr(campaign: AiCampaign): number {
    return campaign.impressions ? round2((campaign.clicks / campaign.impressions) * 100) : 0;
  }

  private async addFreelancerCard(
    cards: NonNullable<MarketingAIResponse["cards"]>,
    platform: string,
    skill: string,
    reason: string,
  ): Promise<void> {
    const candidates = await this.data.approvedPublicFreelancers();
    const match = candidates
      .filter((f) => f.skills.includes(skill) && f.platforms.includes(platform))
      .sort((a, b) => b.rating - a.rating || b.completedJobs - a.completedJobs)[0];
    if (match) {
      cards.push({
        kind: "freelancer",
        title: match.name,
        body: `${reason} ${match.headline ?? ""}`,
        freelancerId: match.id,
        href: `/app/marketplace/${match.id}`,
      });
    }
  }
}
