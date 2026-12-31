import "server-only";

import { logger } from "@/server/logger";
import type { ImageGenerator, MarketingAI, MarketingDataSource } from "../contracts";
import { phpFloat, phpScalarString, round2 } from "../format";
import { AiProviderError, redactSecrets } from "../errors";
import type {
  AiWorkspace,
  AiUser,
  AiProviderEvent,
  CreativeDraft,
  MarketingAIResponse,
  MarketingAICard,
  PlanDraftItem,
  SkillKey,
  PlatformKey,
  SocialChannel,
} from "../types";

export interface DeepSeekClientConfig {
  apiKey: string | null;
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  timeoutMs: number;
  allowSandboxFallback: boolean;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}

function toIsoPlusDays(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function safeDate(value: unknown): string {
  const s = typeof value === "string" ? value : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : toIsoPlusDays(1);
}

/**
 * Exact port of App\Providers\Live\DeepSeekMarketingAI.
 *
 * Differences required by migration safety requirements:
 * - Real per-request timeout via AbortSignal (legacy relied solely on Laravel HTTP timeout config).
 * - Never *silently* replaces a failed real provider response with sandbox fake responses. Failures
 *   propagate to the caller (no credits charged, no chat rows persisted) unless the operator explicitly
 *   opts in via AI_FALLBACK_TO_SANDBOX=true, in which case fallback events are surfaced and logged.
 */
export class DeepSeekMarketingAI implements MarketingAI {
  constructor(
    private readonly fallback: MarketingAI,
    private readonly images: ImageGenerator,
    private readonly data: MarketingDataSource,
    private readonly config: DeepSeekClientConfig,
    private readonly onEvent?: (event: AiProviderEvent) => void,
  ) {}

  private configured(): boolean {
    return Boolean(this.config.apiKey && this.config.apiKey.trim());
  }

  async respond(workspace: AiWorkspace, user: AiUser, message: string): Promise<MarketingAIResponse> {
    try {
      if (!this.configured()) {
        throw new AiProviderError({ reason: "misconfigured", message: "DEEPSEEK_API_KEY is not configured." });
      }
      const decoded = await this.askJson(this.systemPrompt(), await this.workspacePrompt(workspace, message));
      if (!isRecord(decoded) || !decoded.content) {
        throw new AiProviderError({ reason: "invalid_json", message: "DeepSeek returned an empty copilot response." });
      }

      const cards = await this.cards(decoded.cards, workspace.id);
      const result: MarketingAIResponse = {
        content: String(decoded.content),
        cards,
      };
      if (nonEmptyArray(decoded.plan)) {
        result.plan = this.plan(decoded.plan);
      }
      if (isRecord(decoded.creative) && Object.keys(decoded.creative).length > 0) {
        result.creative = await this.creative(decoded.creative, workspace);
      }

      // Never trust model-provided freelancer cards/IDs — only recommend real DB freelancers.
      result.cards = (result.cards ?? []).filter((c) => c.kind !== "freelancer");
      await this.appendFreelancerCard(result.cards, message);

      const out: Record<string, unknown> = { content: result.content, cards: result.cards };
      if (result.plan !== undefined) out.plan = result.plan;
      if (result.creative !== undefined) out.creative = result.creative;
      // Legacy array_filter($result, fn ($v) => $v !== null && $v !== [])
      const filtered = Object.entries(out).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0));
      return Object.fromEntries(filtered) as unknown as MarketingAIResponse;
    } catch (err) {
      return this.handleFailure("respond", err, () => this.fallback.respond(workspace, user, message));
    }
  }

  async jobBrief(workspace: AiWorkspace): Promise<Awaited<ReturnType<MarketingAI["jobBrief"]>>> {
    try {
      if (!this.configured()) {
        throw new AiProviderError({ reason: "misconfigured", message: "DEEPSEEK_API_KEY is not configured." });
      }
      const decoded = await this.askJson(
        "You write concise freelance job briefs for a marketing workspace. Return strict JSON only.",
        await this.workspacePrompt(
          workspace,
          'Write a job brief to fix the weakest performing campaigns. Return {"title","description","skills","platforms","budget"}. skills must be one or more of media_buying, graphic_design, video_editing, copywriting. platforms must be one or more of meta, tiktok. budget must be a number in USD.',
        ),
      );
      if (!isRecord(decoded) || !decoded.title || !decoded.description) {
        throw new AiProviderError({ reason: "invalid_json", message: "DeepSeek returned an incomplete job brief." });
      }

      const allowedSkills: SkillKey[] = ["media_buying", "graphic_design", "video_editing", "copywriting"];
      const rawSkills = Array.isArray(decoded.skills) ? decoded.skills : ["media_buying"];
      const filteredSkills = rawSkills.filter((s): s is SkillKey => allowedSkills.includes(s as SkillKey));
      const skills = filteredSkills.length ? filteredSkills : (["media_buying"] as SkillKey[]);

      const rawPlatforms = Array.isArray(decoded.platforms) ? decoded.platforms : ["meta", "tiktok"];
      const filteredPlatforms = rawPlatforms.filter((p): p is PlatformKey => p === "meta" || p === "tiktok");
      const platforms = filteredPlatforms.length ? filteredPlatforms : (["meta", "tiktok"] as PlatformKey[]);

      return {
        title: String(decoded.title),
        description: String(decoded.description),
        skills,
        platforms,
        budget: Math.max(100, phpFloat(decoded.budget ?? 900)),
      };
    } catch (err) {
      return this.handleFailure("jobBrief", err, () => this.fallback.jobBrief(workspace));
    }
  }

  private async handleFailure<T>(operation: "respond" | "jobBrief", err: unknown, runFallback: () => Promise<T>): Promise<T> {
    const reason = err instanceof AiProviderError ? err.reason : "network";
    const message = err instanceof Error ? err.message : String(err);
    if (!this.config.allowSandboxFallback) {
      logger.warn("DeepSeek request failed (no sandbox fallback — propagating real provider error)", {
        operation,
        reason,
        httpStatus: err instanceof AiProviderError ? err.httpStatus : undefined,
        error: redactSecrets(message),
      });
      if (err instanceof AiProviderError) throw err;
      throw new AiProviderError({ reason: "network", message: message || "DeepSeek request failed" });
    }

    logger.warn("DeepSeek request failed — AI_FALLBACK_TO_SANDBOX=true explicitly enabled, using Sandbox provider", {
      operation,
      reason,
      error: redactSecrets(message),
    });
    this.onEvent?.({ type: "fallback", operation, reason: redactSecrets(message), toProvider: "sandbox" });
    return runFallback();
  }

  private systemPrompt(): string {
    return [
      "You are Rawijli, a senior performance-marketing copilot embedded in a client workspace.",
      "Ground every answer in the supplied facts. Never invent campaign ids, spend, or results.",
      "Return STRICT JSON with this shape:",
      '{"content":"short answer, max 120 words","cards":[{"kind":"metric|campaign|plan|creative","title":"...","body":"...","meta":{"label":"value"},"href":"/app/ads?campaign=..."}],"plan":[{"date":"YYYY-MM-DD","time":"HH:MM","channel":"instagram|facebook|tiktok","kind":"organic|ad","title":"...","caption":"..."}],"creative":{"title":"...","caption":"...","headline":"...","platform":"instagram|facebook|tiktok","aspect_ratio":"4:5|1:1|9:16"}}',
      "Only include plan when the user asks for a calendar/plan. Only include creative when the user asks for a concept/copy.",
      "Do not return markdown, comments, or extra keys.",
    ].join("\n");
  }

  private async workspacePrompt(workspace: AiWorkspace, message: string): Promise<string> {
    const campaigns = (await this.data.campaignsBySpendDesc(workspace.id, 30)).map((campaign) => ({
      id: campaign.id,
      name: campaign.name,
      platform: campaign.platform,
      status: campaign.status,
      objective: campaign.objective,
      daily_budget: campaign.dailyBudget,
      spend: campaign.spend,
      revenue: campaign.revenue,
      roas: campaign.spend > 0 ? round2(campaign.revenue / campaign.spend) : 0,
      ctr: campaign.impressions > 0 ? round2((campaign.clicks / campaign.impressions) * 100) : 0,
    }));

    const facts = {
      workspace: {
        name: workspace.name,
        industry: workspace.industry,
        currency: workspace.currency,
        timezone: workspace.timezone,
      },
      today: toIsoPlusDays(0),
      campaigns,
    };

    return `Workspace facts:\n${JSON.stringify(facts, null, 2)}\n\nUser request:\n${message}`;
  }

  private async askJson(system: string, user: string): Promise<JsonRecord> {
    const apiKey = this.config.apiKey!;
    const url = `${this.config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const payload: Record<string, unknown> = {
      model: this.config.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.3,
      max_tokens: 1200,
      response_format: { type: "json_object" },
    };

    const postOnce = async (bodyPayload: Record<string, unknown>): Promise<Response> => {
      try {
        return await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(this.config.timeoutMs),
          cache: "no-store",
        });
      } catch (err) {
        const name = (err as { name?: string })?.name ?? "";
        const msg = (err as Error)?.message || String(err);
        if (name === "TimeoutError" || name === "AbortError" || /timed? ?out/i.test(msg)) {
          throw new AiProviderError({
            reason: "timeout",
            message: `DeepSeek request timed out after ${this.config.timeoutSeconds}s.`,
            timeoutMs: this.config.timeoutMs,
          });
        }
        throw new AiProviderError({ reason: "network", message: `DeepSeek network error: ${msg}` });
      }
    };

    let response = await postOnce(payload);
    if (response.status === 400) {
      // Legacy behavior: retry once without response_format when provider rejects JSON mode (HTTP 400).
      const retryPayload = { ...payload };
      delete retryPayload.response_format;
      response = await postOnce(retryPayload);
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new AiProviderError({
        reason: "http",
        httpStatus: response.status,
        message: `DeepSeek HTTP ${response.status}`,
        detail: redactSecrets(bodyText),
      });
    }

    const rawBody = await response.text();
    let bodyJson: unknown = null;
    try {
      bodyJson = JSON.parse(rawBody);
    } catch {
      bodyJson = null;
    }
    const choices = isRecord(bodyJson) && Array.isArray(bodyJson.choices) ? bodyJson.choices : [];
    const firstChoice = isRecord(choices[0]) ? choices[0] : {};
    const messageObj = isRecord(firstChoice.message) ? firstChoice.message : {};
    let content = typeof messageObj.content === "string" ? messageObj.content : "";
    content = content.replace(/^```(?:json)?\s*|\s*```$/gm, "").trim();

    let decoded: unknown = null;
    try {
      decoded = JSON.parse(content);
    } catch {
      decoded = null;
    }
    if (!isRecord(decoded)) {
      const start = content.indexOf("{");
      const end = content.lastIndexOf("}");
      if (start !== -1 && end !== -1 && end > start) {
        try {
          decoded = JSON.parse(content.slice(start, end + 1));
        } catch {
          decoded = null;
        }
      }
    }
    if (!isRecord(decoded)) {
      throw new AiProviderError({ reason: "invalid_json", message: "DeepSeek did not return valid JSON." });
    }
    return decoded;
  }

  private async cards(rawCards: unknown, workspaceId: string): Promise<MarketingAICard[]> {
    const campaigns = await this.data.allCampaigns(workspaceId);
    const allowed = new Set(["metric", "campaign", "plan", "creative", "freelancer"]);
    const list = Array.isArray(rawCards) ? rawCards : [];
    const out: MarketingAICard[] = [];

    for (const raw of list) {
      if (!isRecord(raw) || typeof raw.kind !== "string" || !allowed.has(raw.kind) || !raw.title) continue;
      const kind = raw.kind as MarketingAICard["kind"];
      const title = String(raw.title);
      const metaRaw = isRecord(raw.meta) ? raw.meta : {};
      const metaEntries = Object.entries(metaRaw).map(([k, v]) => [k, phpScalarString(v)] as const);
      const meta: Record<string, string> = Object.fromEntries(metaEntries);
      let href: string | undefined = typeof raw.href === "string" && raw.href.length > 0 ? raw.href : undefined;

      if (kind === "campaign") {
        const campaignIdRaw = meta.campaignId ?? null;
        const campaign =
          campaigns.find((c) => c.name === title) ??
          (campaignIdRaw !== null ? campaigns.find((c) => c.id === String(campaignIdRaw)) : undefined);
        if (campaign) {
          href = href ?? `/app/ads?campaign=${campaign.id}`;
          meta.campaignId = campaign.id;
        }
      }

      const card: MarketingAICard = {
        kind,
        title,
        body: raw.body !== undefined && raw.body !== null ? String(raw.body) : "",
        meta,
      };
      if (href !== undefined) card.href = href;
      out.push(card);
    }
    return out;
  }

  private plan(rawPlan: unknown[]): PlanDraftItem[] {
    const allowedChannels: SocialChannel[] = ["instagram", "facebook", "tiktok"];
    return rawPlan
      .filter((item): item is JsonRecord => isRecord(item) && Boolean(item.title))
      .slice(0, 30)
      .map((item) => {
        const channel = allowedChannels.includes(item.channel as SocialChannel) ? (item.channel as SocialChannel) : "instagram";
        const timeRaw = item.time !== undefined && item.time !== null ? String(item.time) : "";
        return {
          date: safeDate(item.date),
          time: /^\d{2}:\d{2}$/.test(timeRaw) ? timeRaw : "10:00",
          channel,
          kind: item.kind === "ad" ? ("ad" as const) : ("organic" as const),
          title: String(item.title),
          caption: item.caption !== undefined && item.caption !== null ? String(item.caption) : "",
        };
      });
  }

  private async creative(rawCreative: JsonRecord, workspace: AiWorkspace): Promise<CreativeDraft> {
    const headline = rawCreative.headline !== undefined && rawCreative.headline !== null && String(rawCreative.headline).length > 0
      ? String(rawCreative.headline)
      : "A clearer reason to choose " + workspace.name;
    const aspect = rawCreative.aspect_ratio === "4:5" || rawCreative.aspect_ratio === "1:1" || rawCreative.aspect_ratio === "9:16"
      ? rawCreative.aspect_ratio
      : "4:5";
    const platform: SocialChannel =
      rawCreative.platform === "instagram" || rawCreative.platform === "facebook" || rawCreative.platform === "tiktok"
        ? rawCreative.platform
        : "instagram";
    const image = await this.images.generate(workspace.id, headline, aspect);

    return {
      title: rawCreative.title !== undefined && rawCreative.title !== null && String(rawCreative.title).length > 0
        ? String(rawCreative.title)
        : "AI concept · " + workspace.name,
      caption: rawCreative.caption !== undefined && rawCreative.caption !== null ? String(rawCreative.caption) : "",
      headline,
      platform,
      aspect_ratio: aspect,
      kind: "generated",
      path: image.path ?? null,
      hue: Number.isFinite(Number(image.hue)) ? Number(image.hue) : 280,
    };
  }

  private async appendFreelancerCard(cards: MarketingAICard[], message: string): Promise<void> {
    const q = message.toLowerCase();
    const keywords = ["freelancer", "hire", "editor", "designer", "buyer", "copywriter"];
    if (!keywords.some((k) => q.includes(k))) return;

    const skill: SkillKey = q.includes("editor") || q.includes("video")
      ? "video_editing"
      : q.includes("designer") || q.includes("design")
        ? "graphic_design"
        : q.includes("copywriter") || q.includes("copy")
          ? "copywriting"
          : "media_buying";
    const platform = q.includes("tiktok") ? "tiktok" : "meta";

    const match = (await this.data.approvedPublicFreelancers())
      .filter((f) => f.skills.includes(skill) && f.platforms.includes(platform))
      .sort((a, b) => b.rating - a.rating || b.completedJobs - a.completedJobs)[0];
    if (!match) return;

    cards.push({
      kind: "freelancer",
      title: match.name,
      body: match.headline ?? "",
      freelancerId: match.id,
      meta: { rating: String(match.rating), platform },
      href: `/app/marketplace/${match.id}`,
    });
  }
}
