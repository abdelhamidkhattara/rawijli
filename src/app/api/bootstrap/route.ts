import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { buildBootstrap } from "@/server/services/bootstrap.service";

export async function GET() {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await buildBootstrap(actor));
  });
}
