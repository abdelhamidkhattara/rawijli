import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { listOwnedSubscriptions } from "@/server/services/workspace.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await listOwnedSubscriptions(actor));
  });
}
