import "server-only";

import type { PaymentProvider } from "./contracts";
import { isSandboxPaymentAllowed, getAppEnvironment } from "./environment";
import { AppError } from "@/server/http/errors";

function assertSandboxDevelopmentOnly(): void {
  if (!isSandboxPaymentAllowed()) {
    throw new AppError({
      message: `Sandbox payments are development-only and are disabled in APP_ENV=${getAppEnvironment()} (no real payment provider is integrated).`,
      status: 503,
      code: "PAYMENT_PROVIDER_UNAVAILABLE",
      expose: true,
    });
  }
}

/**
 * Exact port of App\Providers\Sandbox\SandboxPaymentProvider — DEVELOPMENT/TEST ONLY.
 *
 * IMPORTANT: This is a simulation. It returns deterministic reference/status payloads only and
 * never contacts a payment gateway, charges a card, holds funds, or moves money. Callers record
 * ledger rows marked as sandbox so UI and APIs never claim a real payment or escrow system is active.
 * Hard-blocked when APP_ENV is production (or unset under NODE_ENV=production), even when called directly.
 */
export class SandboxPaymentProvider implements PaymentProvider {
  readonly driver = "sandbox" as const;

  hold(amount: number, reference: string) {
    assertSandboxDevelopmentOnly();
    return { reference: `sandbox_hold_${reference}`, status: "held", amount };
  }

  release(reference: string, amount: number | null = null) {
    assertSandboxDevelopmentOnly();
    return { reference, status: "released", amount };
  }

  refund(reference: string, amount: number | null = null) {
    assertSandboxDevelopmentOnly();
    return { reference, status: "refunded", amount };
  }

  subscribe(plan: string, reference: string) {
    assertSandboxDevelopmentOnly();
    return { reference: `sandbox_subscription_${reference}`, status: "active", plan };
  }
}
