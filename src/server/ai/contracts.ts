import type {
  AiCampaign,
  AiFreelancerCandidate,
  AiUser,
  AiWorkspace,
  GeneratedImage,
  JobBriefResult,
  MarketingAIResponse,
} from "./types";

/**
 * Exact port of App\Contracts\MarketingAI:
 *   respond(Workspace $workspace, User $user, string $message): array
 *   jobBrief(Workspace $workspace): array
 * No provider capabilities are invented beyond these two methods.
 */
export interface MarketingAI {
  respond(workspace: AiWorkspace, user: AiUser, message: string): Promise<MarketingAIResponse>;
  jobBrief(workspace: AiWorkspace): Promise<JobBriefResult>;
}

/** Exact port of App\Contracts\ImageGenerator: generate(string $workspaceId, string $headline, string $aspectRatio = '4:5'): array */
export interface ImageGenerator {
  generate(workspaceId: string, headline: string, aspectRatio?: string): Promise<GeneratedImage>;
}

/** Media storage port for generated images (mirrors legacy MediaStorage::put for SVG strings). */
export interface MediaStorage {
  put(relativePath: string, contents: string): Promise<string>;
  deletePublicPath(publicPath: string): Promise<void>;
}

/** Data access port used by providers so providers remain replaceable and independent of business services. */
export interface MarketingDataSource {
  activeCampaigns(workspaceId: string): Promise<AiCampaign[]>;
  campaignsBySpendDesc(workspaceId: string, limit: number): Promise<AiCampaign[]>;
  allCampaigns(workspaceId: string): Promise<AiCampaign[]>;
  approvedPublicFreelancers(): Promise<AiFreelancerCandidate[]>;
}
