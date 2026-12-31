import "server-only";

import { AppError } from "@/server/http/errors";
import type { PaymentProvider } from "./contracts";
import { SandboxPaymentProvider } from "./sandbox-payment-provider";
import { getAppEnvironment, isSandboxPaymentAllowed } from "./environment";

/**
 * DI for PaymentProvider:
 * - PAYMENT_PROVIDER=sandbox (or unset in local/test environments): SandboxPaymentProvider ONLY when APP_ENV is a
 *   development/test environment ('local' | 'development' | 'testing' | 'test'). Always blocked in APP_ENV=production.
 * - Any non-sandbox PAYMENT_PROVIDER value: no live payment provider is implemented yet, so every operation throws
 *   HTTP 503 PAYMENT_PROVIDER_UNAVAILABLE atomically (never silently substitutes sandbox or pretends a live charge).
 */

export function getPaymentProviderDriver(): string {
  return (process.env.PAYMENT_PROVIDER?.trim() || "sandbox").toLowerCase();
}

export function getPaymentProvider(): PaymentProvider {
  const driver = getPaymentProviderDriver();
  if (driver === "sandbox") {
    if (!isSandboxPaymentAllowed()) {
      throw new AppError({
        message: `Sandbox payments are development-only and are disabled in APP_ENV=${getAppEnvironment()} (no live payment provider is integrated).`,
        status: 503,
        code: "PAYMENT_PROVIDER_UNAVAILABLE",
        expose: true,
      });
    }
    return new SandboxPaymentProvider();
  }
  throw new AppError({
    message: `Payment provider "${driver}" is not integrated. No live payment or escrow provider is active. Use a sandbox-only development APP_ENV for local sandbox simulation.`,
    status: 503,
    code: "PAYMENT_PROVIDER_UNAVAILABLE",
    expose: true,
  });
}

/** Key-free, truthful payment mode description for status endpoints and UI banners. */
export function getPaymentProviderStatus() {
  const driver = getPaymentProviderDriver();
  const sandboxAllowed = isSandboxPaymentAllowed();
  const isSandbox = driver === "sandbox" && sandboxAllowed;
  const appEnv = getAppEnvironment();
  const label =
    driver === "sandbox" && !sandboxAllowed
      ? `Sandbox payments are disabled in APP_ENV=${appEnv} (development-only). Live payments are not integrated, so payment processing is unavailable.`
      : isSandbox
        ? "Sandbox payments — simulated holds, releases, refunds and subscriptions. No real money is charged and no live escrow provider is connected."
        : `Payment provider "${driver}" is not integrated — payment operations are disabled and no live escrow is active.`;
  return {
    provider: driver,
    configured: isSandbox,
    isSandbox,
    mode: isSandbox ? ("sandbox" as const) : ("unconfigured-live" as const),
    livePaymentsActive: false,
    realEscrowActive: false,
    appEnv,
    sandboxAllowed,
    liveProviderIntegrated: false,
    label,
  };
}
