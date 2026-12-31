import { NextRequest } from "next/server";
import { ok, withErrorHandling } from "@/server/http/response";
import { requireAuth } from "@/server/auth/require-auth";
import { readJson } from "@/server/http/request";
import { requestBudgetChange } from "@/server/services/campaign.service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withErrorHandling(async () => {
    const actor = await requireAuth(request);
    const { id } = await params;
    const body = await readJson(request);
    const result = await requestBudgetChange(actor, id, body);
    const isApprovalRequest = typeof result === "object" && result !== null && "id" in result && "status" in result && !("applied" in result);
    return ok(result, { status: isApprovalRequest ? 201 : 200 });
  });
}
