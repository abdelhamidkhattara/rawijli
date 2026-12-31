import "server-only";

import type { MetaConnector, TikTokConnector } from "./contracts";
import { getMetaConfig, getTikTokConfig, shouldUseLiveIntegrations } from "./config";
import { LiveMetaConnector } from "./meta/live-meta-connector";
import { SandboxMetaConnector } from "./meta/sandbox-meta-connector";
import { LiveTikTokConnector } from "./tiktok/live-tiktok-connector";
import { SandboxTikTokConnector } from "./tiktok/sandbox-tiktok-connector";

/**
 * DI registry — exact port of AppServiceProvider connector bindings:
 *   MetaConnector    => useLive('integrations', meta.configured) ? LiveMetaConnector : SandboxMetaConnector
 *   TikTokConnector  => useLive('integrations', tiktok.configured) ? LiveTikTokConnector : SandboxTikTokConnector
 * where useLive = INTEGRATIONS_DRIVER === 'live' || (INTEGRATIONS_DRIVER === 'auto' && configured).
 *
 * OAuth initiation/callback always use the Live OAuth modules (when credentials are configured),
 * independent of connector binding — matching legacy ConnectionOAuthController.
 */
export type ResolvedConnectorDriver = "sandbox" | "live";

export function getMetaConnector(): { connector: MetaConnector; driver: ResolvedConnectorDriver } {
  const configured = getMetaConfig().configured;
  const live = shouldUseLiveIntegrations(configured);
  return live
    ? { connector: new LiveMetaConnector(), driver: "live" }
    : { connector: new SandboxMetaConnector(), driver: "sandbox" };
}

export function getTikTokConnector(): { connector: TikTokConnector; driver: ResolvedConnectorDriver } {
  const configured = getTikTokConfig().configured;
  const live = shouldUseLiveIntegrations(configured);
  return live
    ? { connector: new LiveTikTokConnector(), driver: "live" }
    : { connector: new SandboxTikTokConnector(), driver: "sandbox" };
}

export function getLiveMetaConnector(): LiveMetaConnector {
  return new LiveMetaConnector();
}

export function getLiveTikTokConnector(): LiveTikTokConnector {
  return new LiveTikTokConnector();
}
