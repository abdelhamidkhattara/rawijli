import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { getPaymentProviderStatus } from "@/server/payments/registry";

export async function GET() {
  return withErrorHandling(async () => {
    await requireAuth();
    return ok(getPaymentProviderStatus());
  });
}
