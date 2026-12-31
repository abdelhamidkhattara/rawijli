import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { me } from "@/server/services/auth.service";

export async function GET(_request: Request) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const user = await me(actor.id);
    return ok(user);
  });
}
