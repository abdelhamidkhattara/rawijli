import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { AppError } from "@/server/http/errors";
import { getDb } from "@/server/db/drizzle";
import {
  getPaymentWebhookHandler,
  recordVerifiedWebhookEvent,
  logRejectedWebhook,
} from "@/server/payments/webhooks";

/**
 * Future payment provider webhook ingress.
 * Currently NO live payment provider is integrated, so unregistered providers return honest HTTP 503
 * (non-2xx so external gateways never treat an unprocessed payment event as delivered).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return withErrorHandling(async () => {
    const { provider } = await params;
    if (!/^[a-z0-9_-]{2,32}$/.test(provider)) {
      throw new AppError({ message: "Invalid webhook provider", status: 404, code: "NOT_FOUND" });
    }

    // Read exact raw body for HMAC signature verification — never JSON-parse before verifying.
    const maxBytes = Number(process.env.MAX_WEBHOOK_BODY_BYTES || 262_144);
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new AppError({ message: "Webhook payload too large", status: 413, code: "VALIDATION_ERROR" });
    }

    const handler = getPaymentWebhookHandler(provider);
    if (!handler) {
      logRejectedWebhook(provider, "provider_not_integrated");
      throw new AppError({
        message: `Payment webhook provider "${provider}" is not integrated yet. No payment event was processed.`,
        status: 503,
        code: "PAYMENT_PROVIDER_UNAVAILABLE",
        expose: true,
      });
    }

    // Future provider path (never reached for sandbox/unregistered providers):
    const check = handler.verifySignature(text, request.headers);
    if (!check.ok) {
      logRejectedWebhook(provider, "invalid_signature");
      throw new AppError({ message: "Invalid webhook signature", status: 401, code: "UNAUTHORIZED", expose: true });
    }

    let event;
    try {
      event = handler.parseEvent(text);
    } catch {
      throw new AppError({ message: "Malformed webhook payload", status: 422, code: "VALIDATION_ERROR" });
    }

    const record = await recordVerifiedWebhookEvent(getDb(), { ...event, status: "received" }, text);
    if (record.duplicate) {
      return ok({ received: true, duplicate: true, eventId: event.eventId });
    }
    if (handler.processEvent) {
      await handler.processEvent(event);
      return ok({ received: true, duplicate: false, processed: true, eventId: event.eventId });
    }
    // No domain processor attached yet: recorded idempotently as 'received' (not claimed processed).
    return ok({ received: true, duplicate: false, processed: false, eventId: event.eventId }, { status: 202 });
  });
}
