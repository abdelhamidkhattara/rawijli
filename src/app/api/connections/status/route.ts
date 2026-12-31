import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { integrationStatus } from "@/server/services/connection.service";

export async function GET() {
  return withErrorHandling(async () => {
    await requireAuth();
    return ok(integrationStatus());
  });
}
