import "server-only";

import type { ImageGenerator, MarketingAI } from "./contracts";
import { getAiConfig, type AiConfig } from "./config";
import { getMarketingDataSource } from "./data-source";
import { getMediaStorage } from "./storage";
import { SvgImageGenerator } from "./providers/svg-image-generator";
import { SandboxMarketingAI } from "./providers/sandbox-marketing-ai";
import { DeepSeekMarketingAI } from "./providers/deepseek-marketing-ai";
import type { AiProviderEvent } from "./types";

export type ResolvedAiDriver = "sandbox" | "deepseek";

export interface ResolvedMarketingAI {
  ai: MarketingAI;
  driver: ResolvedAiDriver;
  model: string | null;
  timeoutSeconds: number;
  allowSandboxFallback: boolean;
}

/**
 * Exact port of AppServiceProvider bindings:
 *   ImageGenerator => SvgImageGenerator
 *   MarketingAI    => AI_PROVIDER === 'deepseek' OR (AI_PROVIDER === 'auto' AND DEEPSEEK_API_KEY set)
 *                     ? DeepSeekMarketingAI : SandboxMarketingAI
 *
 * New providers can be plugged in here (or via registerMarketingAIResolver) without changing business modules.
 */
export type MarketingAIResolver = (
  config: AiConfig,
  deps: { sandbox: MarketingAI; images: ImageGenerator; events?: (event: AiProviderEvent) => void },
) => { ai: MarketingAI; driver: ResolvedAiDriver; model: string | null } | null;

let customResolver: MarketingAIResolver | null = null;

/** Allows alternative providers to be registered centrally without touching copilot/brief/creative modules. */
export function registerMarketingAIResolver(resolver: MarketingAIResolver | null): void {
  customResolver = resolver;
}

export function getImageGenerator(): ImageGenerator {
  return new SvgImageGenerator(getMediaStorage());
}

export function createMarketingAI(options?: { onEvent?: (event: AiProviderEvent) => void }): ResolvedMarketingAI {
  const config = getAiConfig();
  const images = getImageGenerator();
  const data = getMarketingDataSource();
  const sandbox = new SandboxMarketingAI(images, data);

  if (customResolver) {
    const custom = customResolver(config, { sandbox, images, events: options?.onEvent });
    if (custom) {
      return {
        ai: custom.ai,
        driver: custom.driver,
        model: custom.model,
        timeoutSeconds: config.timeoutSeconds,
        allowSandboxFallback: config.allowSandboxFallback,
      };
    }
  }

  const configured = Boolean(config.apiKey);
  const live = config.driver === "deepseek" || (config.driver === "auto" && configured);

  if (live) {
    return {
      ai: new DeepSeekMarketingAI(
        sandbox,
        images,
        data,
        {
          apiKey: config.apiKey,
          baseUrl: config.baseUrl,
          model: config.model,
          timeoutSeconds: config.timeoutSeconds,
          timeoutMs: config.timeoutMs,
          allowSandboxFallback: config.allowSandboxFallback,
        },
        options?.onEvent,
      ),
      driver: "deepseek",
      model: config.model,
      timeoutSeconds: config.timeoutSeconds,
      allowSandboxFallback: config.allowSandboxFallback,
    };
  }

  return {
    ai: sandbox,
    driver: "sandbox",
    model: null,
    timeoutSeconds: config.timeoutSeconds,
    allowSandboxFallback: false,
  };
}

/** Key-free status info for /api/connections/status and logging. */
export function getAiRuntimeStatus() {
  const config = getAiConfig();
  const configured = Boolean(config.apiKey);
  const live = config.driver === "deepseek" || (config.driver === "auto" && configured);
  return {
    configured,
    resolvedDriver: live ? ("deepseek" as const) : ("sandbox" as const),
    configuredDriver: config.driver,
    model: live ? config.model : null,
    timeoutSeconds: config.timeoutSeconds,
  };
}
