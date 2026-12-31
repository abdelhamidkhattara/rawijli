import "server-only";

import { createHash } from "node:crypto";
import { AppError } from "@/server/http/errors";
import { type Db } from "@/server/db/drizzle";
import { paymentWebhookEvents } from "@/server/db/schema";
import { logger } from "@/server/logger";

/**
 * Payment webhook architecture (foundation ONLY — no live payment provider is integrated yet).
 *
 * Design guarantees for future real PSPs (Stripe, Paymob, etc.):
 * 1. Signatures MUST be verified over the exact raw request body (before JSON parsing) using a constant-time compare.
 * 2. Every verified webhook event is persisted in `payment_webhook_events` with UNIQUE (provider, external_event_id)
 *    so gateway retries/replays are deduplicated atomically in PostgreSQL before any domain side effect.
 * 3. Unverified or unregistered providers NEVER return a 2xx "success" to the gateway (so real gateways keep retrying
 *    and operators see alerts instead of silently dropping payment state changes).
 * 4. Domain updates for future real providers must reconcile by `provider_reference` on `transactions`
 *    (contracts / milestones / transactions workflows are unchanged; HTTP PSP calls never run inside DB transactions).
 */

export type NormalizedPaymentWebhookEvent = {
  provider: string;
  eventId: string;
  type: string;
  reference?: string | null;
  occurredAt?: string | null;
  data?: Record<string, unknown>;
};

export interface PaymentWebhookHandler {
  readonly provider: string;
  /** Verify signature from raw body + headers. Must be constant-time for MAC comparisons. */
  verifySignature(rawBody: string, headers: Headers): { ok: boolean; reason?: string };
  /** Parse raw body into normalized event (call only AFTER verifySignature succeeds). */
  parseEvent(rawBody: string): NormalizedPaymentWebhookEvent;
  /** Optional future domain processor invoked after idempotent event insert (outside long DB locks). */
  processEvent?(event: NormalizedPaymentWebhookEvent): Promise<void>;
}

type DbOrTx = Pick<Db, "insert">;

declare global {
  var __rawijliWebhookHandlers: Map<string, PaymentWebhookHandler> | undefined;
}

function handlerRegistry(): Map<string, PaymentWebhookHandler> {
  return (globalThis.__rawijliWebhookHandlers ??= new Map<string, PaymentWebhookHandler>());
}

/** Future provider packages call this at server boot to register a verified webhook handler. Sandbox never registers one. */
export function registerPaymentWebhookHandler(handler: PaymentWebhookHandler): void {
  if (!/^[a-z0-9_-]{2,32}$/.test(handler.provider)) throw new Error("Invalid webhook provider identifier");
  handlerRegistry().set(handler.provider, handler);
}

export function getPaymentWebhookHandler(provider: string): PaymentWebhookHandler | null {
  if (!/^[a-z0-9_-]{2,32}$/.test(provider)) return null;
  return handlerRegistry().get(provider) ?? null;
}

/** Test-only cleanup helper (clears registered handlers so isolated tests never leak handlers across tests). */
export function clearPaymentWebhookHandlers(): void {
  handlerRegistry().clear();
}

export type WebhookRecordResult = {
  recorded: boolean;
  duplicate: boolean;
  id: string | null;
};

/**
 * Idempotent webhook persistence on real PostgreSQL: unique (provider, external_event_id) blocks duplicate deliveries.
 * Call ONLY after handler.verifySignature succeeded.
 */
export async function recordVerifiedWebhookEvent(
  executor: DbOrTx,
  event: { provider: string; eventId: string; type: string; reference?: string | null; status?: string },
  rawBody: string,
): Promise<WebhookRecordResult> {
  if (!event.eventId || event.eventId.length > 255) {
    throw new AppError({ message: "Webhook event missing valid id", status: 422, code: "VALIDATION_ERROR" });
  }
  const payloadSha256 = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const inserted = await executor
    .insert(paymentWebhookEvents)
    .values({
      provider: event.provider,
      externalEventId: event.eventId,
      eventType: event.type.slice(0, 120),
      payloadSha256,
      reference: event.reference ? String(event.reference).slice(0, 200) : null,
      status: event.status ?? "received",
    })
    .onConflictDoNothing({
      target: [paymentWebhookEvents.provider, paymentWebhookEvents.externalEventId],
    })
    .returning({ id: paymentWebhookEvents.id });

  if (inserted.length === 0) {
    return { recorded: false, duplicate: true, id: null };
  }
  return { recorded: true, duplicate: false, id: inserted[0].id };
}

export function logRejectedWebhook(provider: string, reason: string): void {
  // Never log raw webhook bodies, signature secrets, or card data.
  logger.warn("Payment webhook rejected (no event processed)", { provider, reason });
}
