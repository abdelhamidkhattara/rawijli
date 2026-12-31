import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { getAiCreditsOverview } from "@/server/ai/credits";

export async function GET(request: NextRequest) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    return ok(await getAiCreditsOverview(actor, request.nextUrl.searchParams));
  });
}
