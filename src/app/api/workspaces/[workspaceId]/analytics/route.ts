import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { buildAnalytics, parseAnalyticsFilters } from "@/server/services/analytics.service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth();
    const { workspaceId } = await params;
    const filters = parseAnalyticsFilters(request.nextUrl.searchParams);
    return ok(await buildAnalytics(actor, workspaceId, filters));
  });
}
