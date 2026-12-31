import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { duplicateCampaign } from "@/server/services/campaign.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const result = await duplicateCampaign(actor, id);
    return ok(result.campaign, { status: 201 });
  });
}
